#!/bin/bash
# Waits for the late-start-only kernel, then: the clock tests on it, and every kernel check and the guest suite on the kernel with everything.
d=$(dirname "$(realpath "$0")"); K=/home/user/workspace/kernels; T=/home/user/workspace/repos/distro-613
while ! grep -q '^start-only ' $K/sizes.txt; do sleep 3; done; sleep 5
"$d/check.sh" $T $K/start-only.wasm lowland-check-tests-integration; cp /tmp/check-lowland-check-tests-integration.log /tmp/clock-start-only.log
"$d/check.sh" $T $K/all.wasm lowland-check-tests-integration runner-check-tests $(nix eval --json $T#checks.x86_64-linux --apply builtins.attrNames 2>/dev/null | jq -r '.[]|select(test("^(basic-init|busybox|kselftests|ltp|coreutils|socat|curl)-check-"))|select(test("scratch")|not)')
echo COMBINED DONE
