#!/usr/bin/env bash
# Produce a scratch rootfs from the locked Linux installation, not the repository.
set -euo pipefail
cd "$(dirname "$0")/.."
root=$(mktemp -d)
trap 'rm -r -- "$root"' EXIT
mkdir -p "$root"/{bin,workspace,etc,proc,dev,sys,opt/builder/node_modules/@esbuild}
node=$(command -v node)
cp -L "$node" "$root/bin/node"
while read -r lib; do
  install -D -m 755 "$lib" "$root$lib"
done < <(ldd "$node" | awk '/=> \// {print $3} /^[[:space:]]*\// {print $1}' | sed 's/^[[:space:]]*//')
arch=$("$node" -p process.arch)
for pkg in react react-dom scheduler esbuild "@esbuild/linux-$arch"; do
  cp -r "node_modules/$pkg" "$root/opt/builder/node_modules/$pkg"
done
cp sandbox/build.mjs "$root/opt/builder/"
chmod -R a+rX "$root"
tar --owner=0 --group=0 -C "$root" -cf - .
