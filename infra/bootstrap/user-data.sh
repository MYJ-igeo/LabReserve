#!/bin/bash
set -euo pipefail
exec > >(tee -a /var/log/labreserve-bootstrap.log) 2>&1
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y ca-certificates curl unzip xz-utils stress-ng
if ! snap list amazon-ssm-agent >/dev/null 2>&1; then
  snap install amazon-ssm-agent --classic
fi
systemctl enable --now snap.amazon-ssm-agent.amazon-ssm-agent.service

cd /tmp
curl --fail --location --retry 5 'https://nodejs.org/dist/v${NodeVersion}/node-v${NodeVersion}-linux-x64.tar.xz' -o node.tar.xz
printf '%s  node.tar.xz\n' '${NodeSha256}' | sha256sum --check -
tar -xJf node.tar.xz -C /usr/local --strip-components=1
curl --fail --location --retry 5 https://awscli.amazonaws.com/awscli-exe-linux-x86_64.zip -o awscliv2.zip
unzip -q awscliv2.zip
./aws/install

id labreserve >/dev/null 2>&1 || useradd --system --home-dir /opt/labreserve --no-create-home --shell /usr/sbin/nologin labreserve
mkdir -p /opt/labreserve
# The archive comes from the private Git repository; instance credentials sign S3 access.
# No GitHub token, long-lived AWS key, or expiring download URL is needed at boot.
for attempt in 1 2 3 4 5; do
  if /usr/local/bin/aws s3 cp 's3://${ArtifactBucket}/${ArtifactKey}' /tmp/labreserve.tar.gz --region '${AWS::Region}'; then break; fi
  sleep 10
done
printf '%s  /tmp/labreserve.tar.gz\n' '${ArtifactSha256}' | sha256sum --check -
tar -xzf /tmp/labreserve.tar.gz -C /opt/labreserve
cd /opt/labreserve
npm ci --omit=dev --no-audit --no-fund
printf '%s\n' '${SourceCommit}' > /opt/labreserve/DEPLOYED_COMMIT
chown -R labreserve:labreserve /opt/labreserve
cat > /etc/labreserve.env <<'ENV'
NODE_ENV=production
PORT=3000
AWS_REGION=${AWS::Region}
INSTRUMENTS_TABLE=LabReserve-Instruments
BOOKINGS_TABLE=LabReserve-Bookings
ENV
chmod 600 /etc/labreserve.env
cat > /etc/systemd/system/labreserve.service <<'SERVICE'
[Unit]
Description=LabReserve Express application
Wants=network-online.target
After=network-online.target
[Service]
Type=simple
User=labreserve
Group=labreserve
WorkingDirectory=/opt/labreserve
EnvironmentFile=/etc/labreserve.env
ExecStart=/usr/local/bin/node /opt/labreserve/server.js
Restart=always
RestartSec=3
TimeoutStopSec=20
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
[Install]
WantedBy=multi-user.target
SERVICE
systemctl daemon-reload
systemctl enable --now labreserve.service
for attempt in $(seq 1 30); do
  if curl --fail --silent http://127.0.0.1:3000/health; then
    printf '\nLabReserve bootstrap complete\n'
    exit 0
  fi
  sleep 2
done
systemctl status labreserve.service --no-pager
exit 1
