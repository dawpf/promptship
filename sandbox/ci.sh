#!/usr/bin/env bash
# Linux integration test. Run on a dedicated, non-root CI account.
set -euo pipefail
export XDG_RUNTIME_DIR="/run/user/$(id -u)"
export DBUS_SESSION_BUS_ADDRESS="unix:path=$XDG_RUNTIME_DIR/bus"
dir=$(mktemp -d)
export PROMPTSHIP_BUILD_SOCKET="$dir/build.sock"
bash sandbox/image.sh | podman import - localhost/promptship-ci:latest
image=$(podman image inspect --format '{{.Id}}' localhost/promptship-ci:latest)
node sandbox/test-isolation.mjs "$image"
env -i HOME="$HOME" USER="$USER" PATH="$PATH" XDG_RUNTIME_DIR="$XDG_RUNTIME_DIR" \
  DBUS_SESSION_BUS_ADDRESS="$DBUS_SESSION_BUS_ADDRESS" node sandbox/server.mjs "$image" "$PROMPTSHIP_BUILD_SOCKET" &
broker=$!
trap 'kill "$broker" || true; rm -f "$PROMPTSHIP_BUILD_SOCKET"; rmdir "$dir"' EXIT
for i in {1..20}; do
  if [[ -S $PROMPTSHIP_BUILD_SOCKET ]]; then break; fi
  kill -0 "$broker"
  sleep 1
done
test -S "$PROMPTSHIP_BUILD_SOCKET"
npm run test:workbench
