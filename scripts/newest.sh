#!/bin/bash
# The clock, monitoring and build-isolation kernels on the newest wasm.
R=/home/user/workspace/repos; d=$(dirname "$(realpath "$0")"); K=/home/user/workspace/kernels
(cd $R/distro-613; nix develop .#linux -c bash $d/build-kernels.sh $R/linux-features $K origin/wasm new/clock rebase/config/monitoring new/builds 2>&1 | grep -v flake)
$d/check.sh $R/distro-613 $K/monitoring.wasm basic-init-check-monitoring
$d/check.sh $R/distro-613 $K/builds.wasm basic-init-check-executor-config
$d/check.sh $R/distro-clock $K/clock.wasm lowland-check-tests-integration
echo NEWEST DONE
