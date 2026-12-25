#!/bin/bash
# unit.sh <worktree> <test file>...: runs lowland tests from a checkout, with that checkout's own pinned kernel and agent image
cd /home/user/workspace/$1 || exit 1; shift
k=$(nix build .#linux --no-link --print-out-paths 2>/dev/null | head -1); c=$(nix develop .#checks.x86_64-linux.lowland-check-tests-integration -c sh -c 'echo "$command $buildPhase"' 2>/dev/null)
a=$(echo "$c" | grep -oE '/nix/store/[^ ]*(agent)[^ ]*' | head -1); [ -z "$a" ] && a=$(nix-store -qR $(nix eval --raw .#checks.x86_64-linux.lowland-check-tests-integration.drvPath 2>/dev/null) | grep -iE 'agent.*(disk|img|erofs).*drv$' | head -1 | xargs -r nix-store -r 2>/dev/null)
echo "kernel $k agent $a"
install -m644 $k/vmlinux.wasm packages/lowland/vmlinux.wasm; install -m644 $a packages/lowland/agent.img
nix develop .#checks.x86_64-linux.lowland-check-tests-integration -c sh -c 'cd packages/lowland && node --test --test-concurrency=1 "$@"' sh "$@"
