#!/bin/sh
# usage: vm.sh <killBusyDisk|busyCpuDisk|...> <cpus>: runs a basic-init test disk on the checkout's dist and kernel
cd /home/user/workspace/repo
x="(builtins.getFlake \"git+file://$PWD\").legacyPackages.x86_64-linux"
disk=$(nix build --no-link --print-out-paths --impure --expr "($x).basic-init.$1" 2>/tmp/vm.err) || { tail -30 /tmp/vm.err; exit 1; }
boot=$(nix build --no-link --print-out-paths --impure --expr "($x).vm-test.bootInitramfs" 2>/dev/null)
cp "$disk" /tmp/vm-$$.img; chmod u+w /tmp/vm-$$.img
$(cat /tmp/node-path) distro/build-support/vm-test/run-test.js --cpus $2 --timeout ${3:-50} packages/lowland/dist/machine/index.js $boot /tmp/vm-$$.img 2>&1 | grep -v "^\[  *[0-9.]*\]"
rm -f /tmp/vm-$$.img
