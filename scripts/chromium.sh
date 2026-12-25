#!/usr/bin/env bash
# usage: chromium.sh <kernel> <distro checkout> <playwright args...>
k=$1 d=$2; shift 2
cp /home/user/workspace/kernels/$k.wasm $d/packages/lowland/vmlinux.wasm
cd /home/user/workspace/repo
nix develop .#checks.x86_64-linux.lowland-check-tests-integration -c bash -c 'cd "$1"; pnpm --filter=lowland build' _ "$d" >/tmp/cr-build.log 2>&1 || { cat /tmp/cr-build.log; exit 9; }
exec nix develop .#checks.x86_64-linux.browser-tests-check-chromium -c bash -c 'cd "$1"; shift; pnpm --filter=@lowland/browser-tests test --project=chromium --reporter=list "$@"' _ "$d" "$@"
