#!/bin/busybox sh
# Builds SQLite and its Zig wrapper, and runs the wrapper's tests on files.

fail() {
  printf 'vm test guest failure: %s\n' "$*"
  exit 1
}

export PATH=/bin:/sbin:/usr/bin:/usr/sbin HOME=/tmp/home
mkdir -p /tmp
for fs in dev:devtmpfs proc:proc; do
  mountpoint -q "/${fs%:*}" || mount -t "${fs#*:}" none "/${fs%:*}" || fail "mounting /${fs%:*} failed"
done

mount -t tmpfs tmpfs /tmp || fail "mounting /tmp failed"
mkdir -p "$HOME"
cp -r /usr/src/sqlite /tmp/sqlite
cd /tmp/sqlite || fail "no sources"
# Not in Debug mode: there, SQLite's interpreter has more than the 50000 local
# variables that engines allow a function.
zig build test -Din_memory=false -Doptimize=safe \
  --system /usr/src/sqlite-packages --summary all ||
  fail "zig build test exited with $?"
