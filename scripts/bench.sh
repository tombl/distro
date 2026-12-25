#!/usr/bin/env bash
# usage: bench.sh "<kernels>" <stall.mjs args after checkout>   (run from the repository root)
B=$(dirname "$(readlink -f "$0")"); W=/home/user/workspace/wt/distro
export B W; nix develop .#checks.x86_64-linux.lowland-check-tests-integration -c bash -c '
kernels=$1; shift
for k in $kernels; do cp /home/user/workspace/kernels/$k.wasm $W/packages/lowland/vmlinux.wasm; echo "== $k"; timeout 600 node $B/stall.mjs $W "$@" 2>&1 | tail -20; done' _ "$@" 2>&1 | grep -v -E "ignoring untrusted|accept-flake"
