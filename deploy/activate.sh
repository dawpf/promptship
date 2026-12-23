#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 1 || $# -gt 2 || ! $1 =~ ^[0-9a-f]{40}$ ]]; then
  echo "Usage: bash activate.sh GIT_COMMIT [RELEASE_ARCHIVE]" >&2
  exit 2
fi

revision=$1
archive=${2:-}
base=/opt/promptship
release="$base/releases/$revision"
current="$base/current"
service=promptship.service
staging=
standby=promptship-standby.service
standby_started=false
switch_dir=
cleanup() {
  if $standby_started; then systemctl stop "$standby"; fi
  if [[ -n $staging ]]; then rm -rf -- "$staging"; fi
  if [[ -n $switch_dir ]]; then rm -rf -- "$switch_dir"; fi
}
trap cleanup EXIT

install -d -m 755 "$base/releases"
exec 9>"$base/.deploy.lock"
flock -n 9 || { echo "A PromptShip deployment is already running." >&2; exit 1; }

if [[ -n $archive && ! -d $release ]]; then
  staging=$(mktemp -d "$base/releases/.staging-XXXXXXXX")
  tar -xzf "$archive" -C "$staging"
  (
    cd "$staging"
    export PATH=/usr/local/bin:/usr/bin:/bin
    npm ci --omit=dev --no-audit --no-fund
  )
  chmod 755 "$staging"
  mv -T -- "$staging" "$release"
  staging=
fi

if [[ ! -r $release/.next/BUILD_ID || ! -r $release/node_modules/next/dist/bin/next ]]; then
  echo "Release $revision is unavailable or incomplete." >&2
  exit 1
fi

if [[ -e $current && ! -L $current ]]; then
  echo "$current must be a release symlink." >&2
  exit 1
fi
previous=$(readlink "$current" || true)

healthy() {
  local response port=${1:-3217}
  response=$(curl -fsS --max-time 2 "http://127.0.0.1:$port/promptship/healthz" 2>/dev/null ||
    curl -fsS --max-time 2 "http://127.0.0.1:$port/healthz" 2>/dev/null) &&
    [[ $response == '{"service":"promptship","status":"ok"}' ]]
}

wait_for_health() {
  local attempt
  for ((attempt = 0; attempt < 20; attempt++)); do
    if [[ -n ${1:-} ]] && ! systemctl is-active --quiet "$standby"; then return 1; fi
    if healthy "$@"; then return 0; fi
    sleep 1
  done
  return 1
}

switch_to() {
  ln -s -- "$1" "$switch_dir/current"
  mv -Tf -- "$switch_dir/current" "$current"
}

worker=promptship-generation.service
worker_ready() {
  [[ ! -f $current/.next/generation-worker.cjs ]] || systemctl is-active --quiet "$worker"
}
restart_worker() {
  if [[ -f $current/.next/generation-worker.cjs ]]; then
    systemctl restart "$worker" && worker_ready
  elif systemctl is-active --quiet "$worker"; then
    systemctl stop "$worker"
  fi
}

builder_ready() {
  [[ ! -f $release/deploy/builder.sh ]] ||
    { [[ $(readlink /opt/promptship/builder/active) == "$release" ]] && systemctl is-active --quiet promptship-builder; }
}
if [[ $previous == "$release" ]] && healthy && worker_ready && builder_ready; then
  echo "PromptShip $revision is already healthy."
  exit 0
fi

workbench_env=/etc/promptship/workbench.env
if [[ -f $workbench_env && -f $release/scripts/migrate.mjs ]]; then
  /usr/local/bin/node --env-file="$workbench_env" "$release/scripts/migrate.mjs"
fi

switch_dir=$(mktemp -d "$base/.switch-XXXXXXXX")
restore_builder() {
  if [[ -n $previous && -f $previous/deploy/builder.sh ]]; then
    bash "$previous/deploy/builder.sh" "$previous"
  elif [[ -f $release/deploy/builder.sh ]]; then
    systemctl disable --now promptship-builder || true
  fi
}
if [[ -f $release/deploy/builder.sh ]] && ! bash "$release/deploy/builder.sh" "$release"; then
  restore_builder
  exit 1
fi
# Keep serving the previous release until the replacement answers directly.
warm_standby() {
  [[ -n $previous && -f /etc/nginx/conf.d/promptship-upstream.conf ]] || return 0
  [[ -z $(ss -lntH 'sport = :3218') ]] || return 1
  systemctl start "$standby" || return 1
  standby_started=true
  wait_for_health 3218
}
if ! warm_standby; then
  echo "Standby unavailable, keeping the current workbench." >&2
  restore_builder
  exit 1
fi
switch_to "$release"

if restart_worker && systemctl restart "$service" && wait_for_health && worker_ready; then
  echo "PromptShip $revision is healthy."
  exit 0
fi

echo "PromptShip $revision failed to start or become healthy." >&2
journalctl -u "$service" -n 20 --no-pager >&2 || true
if [[ -n $previous && $previous != "$release" ]]; then
  switch_to "$previous"
  restore_builder
  restart_worker
  systemctl restart "$service"
  wait_for_health
  echo "Restored $previous." >&2
elif [[ -z $previous ]]; then
  systemctl stop "$service"
  if systemctl is-active --quiet "$worker"; then systemctl stop "$worker"; fi
  rm -- "$current"
fi
exit 1
