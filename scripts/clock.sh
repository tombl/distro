#!/bin/bash
# The guest suite with the clock tests: today's kernel, then the fixed one.
d=$(dirname "$(realpath "$0")"); K=/home/user/workspace/kernels; T=/home/user/workspace/repos/distro-clock
for k in wasm host-sleep; do "$d/check.sh" $T $K/$k.wasm lowland-check-tests-integration; cp /tmp/check-lowland-check-tests-integration.log /tmp/clock-$k.log; done
