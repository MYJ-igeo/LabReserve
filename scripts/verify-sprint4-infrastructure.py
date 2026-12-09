#!/usr/bin/env python3
"""Exercise only the LabReserve Sprint 4 ASG. CPU load stops automatically after 7 minutes."""
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import subprocess
import threading
import time
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
REGION = 'us-east-1'
ENV = {**os.environ, 'AWS_PAGER': ''}
manifest = json.loads((ROOT / 'infra/sprint4-resources.json').read_text())
outputs = manifest['outputs']
ASG = outputs['AutoScalingGroup']
TG = outputs['TargetGroupArn']
BASE = outputs['ApplicationUrl']
REPORT = ROOT / 'infra/sprint4-infrastructure-verification.json'
report = {'startedAt': datetime.now(timezone.utc).isoformat(), 'applicationUrl': BASE, 'sourceCommit': manifest['sourceCommit'], 'events': [], 'samples': []}

def aws(*args):
    result = subprocess.run(['aws', *args, '--region', REGION, '--output', 'json'], capture_output=True, text=True, env=ENV)
    if result.returncode: raise RuntimeError(result.stderr.strip())
    return json.loads(result.stdout) if result.stdout.strip() else None

def persist():
    REPORT.write_text(json.dumps(report, indent=2) + '\n')

def event(name, **details):
    value = {'at': datetime.now(timezone.utc).isoformat(), 'event': name, **details}
    report['events'].append(value)
    persist()
    print(json.dumps(value), flush=True)

def state():
    group = aws('autoscaling', 'describe-auto-scaling-groups', '--auto-scaling-group-names', ASG)['AutoScalingGroups'][0]
    targets = aws('elbv2', 'describe-target-health', '--target-group-arn', TG)['TargetHealthDescriptions']
    instances = group['Instances']
    healthy = [entry['Target']['Id'] for entry in targets if entry['TargetHealth']['State'] == 'healthy']
    result = {'at': datetime.now(timezone.utc).isoformat(), 'desired': group['DesiredCapacity'], 'min': group['MinSize'], 'max': group['MaxSize'],
              'instances': [{'id': item['InstanceId'], 'az': item['AvailabilityZone'], 'state': item['LifecycleState'], 'health': item['HealthStatus']} for item in instances],
              'targets': [{'id': entry['Target']['Id'], 'state': entry['TargetHealth']['State']} for entry in targets], 'healthy': healthy}
    report['samples'].append(result)
    persist()
    print(json.dumps({'at': result['at'], 'desired': result['desired'], 'instances': len(instances), 'healthy': len(healthy)}), flush=True)
    return result

def wait_for(predicate, timeout, label):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        current = state()
        if predicate(current): return current
        time.sleep(25)
    raise RuntimeError('Timed out: ' + label)

def ssm(instance, commands, timeout=120):
    command = aws('ssm', 'send-command', '--instance-ids', instance, '--document-name', 'AWS-RunShellScript',
                  '--parameters', json.dumps({'commands': commands, 'executionTimeout': [str(timeout)]}), '--timeout-seconds', '120')['Command']['CommandId']
    deadline = time.monotonic() + timeout + 60
    while time.monotonic() < deadline:
        try: result = aws('ssm', 'get-command-invocation', '--command-id', command, '--instance-id', instance)
        except RuntimeError as error:
            if 'InvocationDoesNotExist' not in str(error): raise
            time.sleep(2)
            continue
        if result['Status'] == 'Success': return result.get('StandardOutputContent', '')
        if result['Status'] in ['Failed', 'Cancelled', 'TimedOut']:
            raise RuntimeError(f"SSM {instance}: {result.get('StandardErrorContent', '')} {result.get('StandardOutputContent', '')}")
        time.sleep(2)
    raise RuntimeError('SSM command timeout')

class Monitor:
    def __init__(self):
        self.stop = threading.Event()
        self.results = []
        self.thread = threading.Thread(target=self.run, daemon=True)
    def run(self):
        while not self.stop.is_set():
            started = time.monotonic()
            try:
                with urllib.request.urlopen(BASE + '/api/instruments', timeout=5) as response:
                    body = json.load(response)
                    code = response.status if isinstance(body, list) and len(body) >= 6 else 'invalid-body'
            except Exception as error: code = str(error)
            self.results.append({'at': datetime.now(timezone.utc).isoformat(), 'status': code, 'ms': round((time.monotonic() - started) * 1000)})
            self.stop.wait(2)
    def __enter__(self): self.thread.start(); return self
    def __exit__(self, *args): self.stop.set(); self.thread.join(timeout=7)
    def summary(self):
        return {'requests': len(self.results), 'successful': sum(item['status'] == 200 for item in self.results),
                'transientErrors': [item for item in self.results if item['status'] != 200]}

load_instances = []
stopped_app = None
try:
    baseline = wait_for(lambda s: s['desired'] == 2 and len(s['instances']) == 2 and len(s['healthy']) == 2 and all(i['state'] == 'InService' for i in s['instances']), 900, 'two healthy instances')
    assert baseline['min'] == 2 and baseline['max'] == 4
    assert len({i['az'] for i in baseline['instances']}) == 2
    original = [i['id'] for i in baseline['instances']]
    policies = aws('autoscaling', 'describe-policies', '--auto-scaling-group-name', ASG)['ScalingPolicies']
    target = next(p for p in policies if p['PolicyType'] == 'TargetTrackingScaling')
    assert target['TargetTrackingConfiguration']['TargetValue'] == 50.0
    event('baseline_two_az', instances=baseline['instances'], cpuTarget=50, healthCheckType='ELB')
    for instance in original:
        detail = ssm(instance, ['set -e', 'systemctl is-enabled labreserve', 'systemctl is-active labreserve', 'cat /opt/labreserve/DEPLOYED_COMMIT', 'curl -fsS http://127.0.0.1:3000/health'])
        event('fresh_instance_bootstrap_verified', instance=instance, output=detail)

    reboot_id = original[0]
    before = ssm(reboot_id, ['cat /proc/sys/kernel/random/boot_id']).strip()
    aws('ec2', 'reboot-instances', '--instance-ids', reboot_id)
    time.sleep(30)
    deadline = time.monotonic() + 300
    while True:
        try:
            after = ssm(reboot_id, ['set -e', 'cat /proc/sys/kernel/random/boot_id', 'systemctl is-active labreserve', 'curl -fsS http://127.0.0.1:3000/health'], 30)
            if before not in after and 'active' in after and 'OK' in after: break
        except RuntimeError:
            if time.monotonic() > deadline: raise
        if time.monotonic() > deadline: raise RuntimeError('Reboot did not restart the application')
        time.sleep(10)
    event('reboot_persistence_verified', instance=reboot_id, beforeBootId=before, afterOutput=after)
    wait_for(lambda s: len(s['healthy']) == 2, 300, 'health after reboot')

    for instance in original:
        ssm(instance, ['systemd-run --unit=labreserve-load-test --property=RuntimeMaxSec=420 /usr/bin/stress-ng --cpu 2 --timeout 420s'])
        load_instances.append(instance)
    event('cpu_load_started', instances=original, automaticStopSeconds=420)
    scale_out = wait_for(lambda s: len(s['instances']) >= 3 and len(s['healthy']) >= 3, 900, 'natural CPU target-tracking scale out')
    event('scale_out_verified', desired=scale_out['desired'], healthy=len(scale_out['healthy']), instances=scale_out['instances'])
    for instance in load_instances:
        ssm(instance, ['systemctl stop labreserve-load-test || true'])
    load_instances = []
    event('cpu_load_stopped')

    # Terminate a known original instance; ASG preserves desired capacity.
    victim = original[0]
    with Monitor() as monitor:
        aws('autoscaling', 'terminate-instance-in-auto-scaling-group', '--instance-id', victim, '--no-should-decrement-desired-capacity')
        event('instance_failure_injected', instance=victim)
        recovered = wait_for(lambda s: victim not in [i['id'] for i in s['instances']] and len(s['healthy']) >= s['desired'] and len(s['instances']) == s['desired'], 900, 'replacement after instance termination')
    event('instance_failure_recovered', removedInstance=victim, instances=recovered['instances'], http=monitor.summary())

    # Stop the app explicitly so systemd Restart=always does not restart it.
    victim = original[1]
    current = state()
    if victim not in [i['id'] for i in current['instances']]:
        raise RuntimeError('Original app-failure test instance was already removed')
    seen_unhealthy = False
    stopped_app = victim
    with Monitor() as monitor:
        ssm(victim, ['systemctl stop labreserve', '! systemctl is-active --quiet labreserve'])
        event('application_failure_injected', instance=victim, action='systemctl stop labreserve')
        deadline = time.monotonic() + 1200
        while time.monotonic() < deadline:
            current = state()
            target_state = next((item['state'] for item in current['targets'] if item['id'] == victim), None)
            if target_state in ['unhealthy', 'draining']: seen_unhealthy = True
            if victim not in [i['id'] for i in current['instances']] and len(current['healthy']) >= current['desired'] and len(current['instances']) == current['desired']: break
            time.sleep(10)
        else: raise RuntimeError('ASG did not recover the stopped application')
    stopped_app = None
    event('application_failure_recovered', removedInstance=victim, targetMarkedUnhealthyOrDraining=seen_unhealthy, instances=current['instances'], http=monitor.summary())

    final = wait_for(lambda s: s['desired'] == 2 and len(s['instances']) == 2 and len(s['healthy']) == 2 and len({i['az'] for i in s['instances']}) == 2, 1800, 'natural CPU scale in to two')
    event('scale_in_verified', instances=final['instances'], min=final['min'], desired=final['desired'], max=final['max'])
    report['completedAt'] = datetime.now(timezone.utc).isoformat()
    report['status'] = 'passed'
    report['capacityTimeline'] = [{'at': sample['at'], 'desired': sample['desired'], 'membersIncludingTerminating': len(sample['instances']), 'healthyTargets': len(sample['healthy'])} for sample in report.pop('samples')]
    persist()
except Exception as error:
    report['status'] = 'failed'
    report['error'] = str(error)
    persist()
    raise
finally:
    if stopped_app:
        try: ssm(stopped_app, ['systemctl start labreserve'], 30)
        except Exception: pass
    for instance in load_instances:
        try: ssm(instance, ['systemctl stop labreserve-load-test || true'], 30)
        except Exception: pass
