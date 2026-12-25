#!/bin/busybox sh

fail() {
  printf 'vm test guest failure: %s\n' "$*"
  exit 1
}

export PATH=/bin:/sbin:/usr/bin:/usr/sbin
mount -t devtmpfs devtmpfs /dev || fail "mounting devtmpfs failed"
mount -t proc proc /proc || fail "mounting proc failed"
mount -t tmpfs tmpfs /tmp || fail "mounting tmpfs failed"
cd /tmp || fail "no /tmp"
ip link set lo up || fail "could not start loopback"

for group in system library files; do
  timeout 60 "zig-test-$group" >log 2>&1
  status=$?
  tr '\r' '\n' <log | grep -v 'OK$\|\.\.\.$\|SKIP$' | tail -n 20
  [ "$status" -eq 0 ] || fail "zig-test-$group exited with $status"
  # A filter that matches nothing must not look like a pass.
  [ "$(grep -c 'OK$' log)" -gt 90 ] || fail "zig-test-$group ran almost no tests"
done
