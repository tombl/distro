#!/bin/bash
# After the CPU-limit runs: what failed on the kernel with everything, and BusyBox's network test with and without IPv6.
d=$(dirname "$(realpath "$0")"); K=/home/user/workspace/kernels; T=/home/user/workspace/repos/distro-613
while ! grep -q 'INTERRUPT DONE' /tmp/interrupt.txt; do sleep 5; done
"$d/check.sh" $T $K/all.wasm busybox-check-networking kselftests-check-{futex,kcmp,mqueue,openat2,pidfd}
"$d/check.sh" $T $K/ipv6.wasm busybox-check-networking curl-check-transfers socat-check-addresses git-check-remote dropbear-check-session
"$d/check.sh" $T $K/wasm.wasm busybox-check-networking
echo RERUN DONE
