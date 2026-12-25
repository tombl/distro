#!/usr/bin/env bash
# usage: webkit.sh <kernel> <distro checkout> <playwright args...>
k=$1 d=$2; shift 2
cp /home/user/workspace/kernels/$k.wasm $d/packages/lowland/vmlinux.wasm
cd /home/user/workspace/repo
nix develop .#checks.x86_64-linux.lowland-check-tests-integration -c bash -c 'cd "$1"; pnpm --filter=lowland build' _ "$d" >/tmp/wk-build.log 2>&1 || { cat /tmp/wk-build.log; exit 9; }
exec nix develop .#checks.x86_64-linux.browser-tests-check-webkit -c bash -c 'cd "$1"; shift; pnpm --filter=@lowland/browser-tests test --project=webkit --reporter=list "$@"' _ "$d" "$@"
