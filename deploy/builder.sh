#!/usr/bin/env bash
set -euo pipefail
release=$1
base=/opt/promptship/builder
user=promptship-builder
uid=$(id -u "$user")
install -d -m 755 "$base"
export PATH=/usr/local/bin:/usr/bin:/bin
rootless() (
  cd /var/lib/promptship-builder
  exec /usr/sbin/runuser -u "$user" -- env -i HOME="$PWD" USER="$user" LOGNAME="$user" PATH="$PATH" \
    XDG_RUNTIME_DIR="/run/user/$uid" DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$uid/bus" podman "$@"
)
systemctl start "user@$uid.service"
tag="localhost/promptship-builder:$(basename "$release")"
if ! rootless image exists "$tag"; then
  bash "$release/sandbox/image.sh" | rootless import - "$tag"
fi
image=$(rootless image inspect --format '{{.Id}}' "$tag")
[[ $image =~ ^[a-f0-9]{64}$ ]]
printf 'IMAGE=%s\n' "$image" > "$release/image.env"
install -d /etc/systemd/system/promptship.service.d "/etc/systemd/system/user-$uid.slice.d"
printf '[Service]\nSupplementaryGroups=promptship-build-client\n' > /etc/systemd/system/promptship.service.d/build.conf
printf '[Slice]\nMemoryMax=512M\nTasksMax=160\nCPUQuota=100%%\n' > "/etc/systemd/system/user-$uid.slice.d/promptship.conf"
sed "s/BUILDER_UID/$uid/g" "$release/deploy/promptship-builder.service" > /etc/systemd/system/promptship-builder.service
ln -sfn "$release" "$base/active"
systemctl daemon-reload
systemctl enable promptship-builder
systemctl restart promptship-builder
socket=/run/promptship-builder/build.sock
for i in {1..20}; do
  if [[ -S $socket ]]; then break; fi
  sleep 1
done
# Verify a real cold build before switching the workbench.
curl -fsS --max-time 28 --unix-socket "$socket" --data-binary '{"src/main.tsx":"import React from \"react\";console.log(React.version)"}' \
  "http://localhost/$(cat /proc/sys/kernel/random/uuid)" |
  node -e 'const r=JSON.parse(require("fs").readFileSync(0));if(r.error||!r.js||!r.report?.cleaned||r.report.image!==process.argv[1]||r.report.exitCode!==0)throw Error("Sandbox probe failed");console.log(r.report)' "$image"
