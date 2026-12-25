#!/bin/busybox sh
# Compiles translate-c, whose C parser overflowed Chromium's stack with the C backend.
fail() { printf 'vm test guest failure: %s\n' "$*"; exit 1; }
export PATH=/bin:/sbin:/usr/bin:/usr/sbin HOME=/tmp/home TERM=dumb
mkdir -p /tmp
for fs in dev:devtmpfs proc:proc; do mountpoint -q "/${fs%:*}" || mount -t "${fs#*:}" none "/${fs%:*}" || fail mount; done
mount -t tmpfs tmpfs /tmp || fail tmp; mkdir -p "$HOME"; ip link set lo up; cd /tmp
tar xf /usr/src/zig.tar -C / || fail zig
C=/usr/lib/zig/compiler
echo 'pub const main = @import("translate-c/main.zig").main;' >$C/tc.zig
for mode in Debug ReleaseSafe; do
  zig build-exe -O$mode --name tc -lc --dep aro -Mroot=$C/tc.zig -Maro=$C/aro/aro.zig || fail "$mode build exited with $?"
  ls -l tc
done
