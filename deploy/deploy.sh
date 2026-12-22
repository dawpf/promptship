#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 1 || $# -gt 2 || ! $1 =~ ^[[:alnum:]][[:alnum:].@_-]*$ ]]; then
  echo "Usage: $0 SSH_HOST [GIT_REF]" >&2
  exit 2
fi

host=$1
repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
revision=$(git -C "$repo" rev-parse --verify --end-of-options "${2:-HEAD}^{commit}")
staging=$(mktemp -d)
remote_archive=
cleanup() {
  if [[ -n $remote_archive ]]; then
    ssh -o BatchMode=yes "$host" "rm -f -- '$remote_archive'" || true
  fi
  rm -rf -- "$staging"
}
trap cleanup EXIT

mkdir "$staging/source"
git -C "$repo" archive "$revision" | tar -x -C "$staging/source"
(
  cd "$staging/source"
  export NEXT_TELEMETRY_DISABLED=1 PROMPTSHIP_RELEASE="$revision"
  npm ci --no-audit --no-fund
  npm run check
  COPYFILE_DISABLE=1 tar --no-xattrs -czf "$staging/release.tar.gz" --exclude=.next/cache \
    .next package.json package-lock.json next.config.mjs db android sandbox deploy/builder.sh deploy/promptship-builder.service scripts/migrate.mjs scripts/apk-worker.mjs
)

remote_archive=$(ssh -o BatchMode=yes "$host" 'mktemp /tmp/promptship-XXXXXXXX.tar.gz')
if [[ ! $remote_archive =~ ^/tmp/promptship-[a-zA-Z0-9]{8}\.tar\.gz$ ]]; then
  remote_archive=
  echo "Unexpected remote upload path." >&2
  exit 1
fi
ssh -o BatchMode=yes "$host" "cat > '$remote_archive'" < "$staging/release.tar.gz"
ssh -o BatchMode=yes "$host" bash -s -- "$revision" "$remote_archive" \
  < "$staging/source/deploy/activate.sh"
