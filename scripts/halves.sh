#!/bin/bash
# Tests the clock and inotify halves with their real pins, one check at a time; then builds and tests linux#135 on today's wasm.
R=/home/user/workspace/repos; d=$(dirname "$(realpath "$0")"); K=/home/user/workspace/kernels
run() { local t=$1; shift; for c in "$@"; do s=$SECONDS; nix build --no-link -L $R/$t#checks.x86_64-linux.$c >/tmp/half-$t-$c.log 2>&1 && r=PASS || r=FAIL; echo "$t $c $r $((SECONDS-s))s"; done; }
run distro-clock lowland-check-tests-integration runner-check-tests linux-check-headers formatting browser-tests-check-chromium browser-tests-check-firefox browser-tests-check-webkit
run distro-split basic-init-check-inotify linux-check-headers formatting by-name lowland-check-tests-integration coreutils-check-textops
(cd $R/distro-613; nix develop .#linux -c bash $d/build-kernels.sh $R/linux-features $K origin/wasm rebase/config/monitoring 2>&1 | grep -v flake)
$d/check.sh $R/distro-613 $K/monitoring.wasm basic-init-check-monitoring basic-init-check-boot
echo HALVES DONE
