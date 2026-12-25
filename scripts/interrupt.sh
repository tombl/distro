#!/bin/bash
# After the combined run: builds CPU limits on fix/interrupt-user-mode, and tests both kinds of program on it.
d=$(dirname "$(realpath "$0")"); R=/home/user/workspace/repos; K=/home/user/workspace/kernels
while ! grep -q 'COMBINED DONE' /tmp/combined.txt; do sleep 5; done
(cd $R/distro-613; nix develop .#linux -c bash "$d/build-kernels.sh" $R/linux-features $K local/cpu-interrupt)
for i in 1 2 3; do "$d/check.sh" $R/distro-interrupt $K/cpu-interrupt.wasm basic-init-check-cpu-limit basic-init-check-scratch-cpu-compute; grep -h 'compute only' /tmp/check-basic-init-check-scratch-cpu-compute.log; cp /tmp/check-basic-init-check-scratch-cpu-compute.log /tmp/interrupt-$i.log; echo "// run $i" >> $R/distro-interrupt/distro/by-name/basic-init/tests/scratch-cpu-compute.c; git -C $R/distro-interrupt add -A; done
echo INTERRUPT DONE
