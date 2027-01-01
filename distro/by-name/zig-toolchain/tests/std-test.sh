#!/bin/busybox sh

fail() {
  printf 'vm test guest failure: %s\n' "$*"
  exit 1
}

export PATH=/bin:/sbin:/usr/bin:/usr/sbin
mount -t devtmpfs devtmpfs /dev || fail "mounting devtmpfs failed"
mkdir -p /tmp
cd /tmp || fail "no /tmp"
ip link set lo up || fail "could not start loopback"

expected='threads 4000
file contents
child argument
exit 7
tcp 8 clients'
for program in zig-smoke zig-smoke-debug zig-smoke-no-libc; do
  actual=$($program) || fail "$program exited with $?"
  [ "$actual" = "$expected" ] || fail "$program printed: $actual"
done
