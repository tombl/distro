#!/usr/bin/env bash
# usage: suite.sh <kernel> <distro checkout>   runs the lowland suite on that kernel
nix develop /home/user/workspace/repo#checks.x86_64-linux.lowland-check-tests-integration -c bash -c '
cp /home/user/workspace/kernels/$1.wasm $2/packages/lowland/vmlinux.wasm; cd $2; pnpm --filter=lowland build >/dev/null; pnpm --filter=lowland test 2>&1' _ "$1" "$2"
