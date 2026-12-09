#!/usr/bin/env python3
"""Deploy the application from an immutable private Git archive, without GitHub credentials on EC2."""
import hashlib
import json
import os
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[1]
os.chdir(ROOT)
REGION = 'us-east-1'
STACK = 'labreserve-sprint4'
ENV = {**os.environ, 'AWS_PAGER': ''}

def aws(*args):
    result = subprocess.run(['aws', *args, '--region', REGION, '--output', 'json'], text=True, capture_output=True, env=ENV)
    if result.returncode:
        raise RuntimeError(result.stderr.strip())
    return json.loads(result.stdout) if result.stdout.strip() else None

def deploy(parameters):
    subprocess.run(['aws', 'cloudformation', 'deploy', '--region', REGION, '--stack-name', STACK,
                    '--template-file', str(work / 'sprint4.template.json'), '--capabilities', 'CAPABILITY_IAM',
                    '--no-fail-on-empty-changeset', '--tags', 'Project=LabReserve',
                    '--parameter-overrides', *[f'{key}={value}' for key, value in parameters.items()]], check=True, env=ENV)

foundation = aws('cloudformation', 'describe-stacks', '--stack-name', 'labreserve-sprint1')['Stacks'][0]
values = {entry['OutputKey']: entry['OutputValue'] for entry in foundation['Outputs']}
subprocess.run(['git', 'fetch', 'origin', 'main'], check=True, env=ENV)
commit = subprocess.check_output(['git', 'rev-parse', 'origin/main'], text=True).strip()
work = ROOT / '.deployment'
work.mkdir(exist_ok=True)
template = json.loads((ROOT / 'infra/sprint4.json').read_text())
template['Resources']['LaunchTemplate']['Properties']['LaunchTemplateData']['UserData']['Fn::Base64']['Fn::Sub'] = (ROOT / 'infra/bootstrap/user-data.sh').read_text()
(work / 'sprint4.template.json').write_text(json.dumps(template, indent=2) + '\n')
aws('cloudformation', 'validate-template', '--template-body', 'file://' + str(work / 'sprint4.template.json'))
archive = work / f'{commit}.tar.gz'
subprocess.run(['git', 'archive', '--format=tar.gz', f'--output={archive}', commit], check=True)
digest = hashlib.sha256(archive.read_bytes()).hexdigest()
parameters = {key: values[value] for key, value in {
    'VpcId': 'Vpc', 'PublicSubnetA': 'PublicSubnetA', 'PublicSubnetB': 'PublicSubnetB',
    'AlbSecurityGroup': 'AlbSecurityGroup', 'AppSecurityGroup': 'AppSecurityGroup',
    'AppRoleName': 'AppRole', 'AppInstanceProfile': 'AppInstanceProfile'}.items()}
parameters.update(ArtifactKey=f'releases/{commit}.tar.gz', ArtifactSha256=digest, SourceCommit=commit)
try:
    aws('cloudformation', 'describe-stacks', '--stack-name', STACK)
    exists = True
except RuntimeError as error:
    if 'does not exist' not in str(error):
        raise
    exists = False

if not exists:
    print('Creating private artifact bucket, ALB and launch template before starting instances.', flush=True)
    deploy({**parameters, 'MinCapacity': 0, 'DesiredCapacity': 0})
outputs = {entry['OutputKey']: entry['OutputValue'] for entry in aws('cloudformation', 'describe-stacks', '--stack-name', STACK)['Stacks'][0]['Outputs']}
print('Uploading the immutable application archive to the private bucket.', flush=True)
subprocess.run(['aws', 's3', 'cp', str(archive), f"s3://{outputs['ArtifactBucket']}/{parameters['ArtifactKey']}", '--region', REGION, '--sse', 'AES256', '--only-show-errors'], check=True, env=ENV)
print('Starting the application with min 2 / desired 2 / max 4 across two AZs.', flush=True)
deploy({**parameters, 'MinCapacity': 2, 'DesiredCapacity': 2})
stack = aws('cloudformation', 'describe-stacks', '--stack-name', STACK)['Stacks'][0]
manifest = {'stackName': STACK, 'region': REGION, 'sourceCommit': commit, 'artifactKey': parameters['ArtifactKey'],
            'artifactSha256': digest, 'outputs': {entry['OutputKey']: entry['OutputValue'] for entry in stack['Outputs']}}
(ROOT / 'infra/sprint4-resources.json').write_text(json.dumps(manifest, indent=2) + '\n')
print(json.dumps(manifest, indent=2), flush=True)
