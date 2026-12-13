#!/bin/busybox sh

fail() {
  printf 'vm test guest failure: %s\n' "$*"
  echo "::vm-test::fail"
  while :; do :; done
}

export PATH=/bin:/sbin:/usr/bin:/usr/sbin
export ZIG_SMOKE=works

mount -t devtmpfs devtmpfs /dev || fail "mounting devtmpfs failed"

greeter | grep -F 'zig build test' || fail "zig init binary failed"
for mode in Debug ReleaseSafe; do
  "zig-smoke-$mode" alpha beta || fail "zig $mode smoke exited with $?"
done

echo "::vm-test::pass"
while :; do :; done
