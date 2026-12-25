#!/bin/busybox sh
# Builds tree-sitter and its C grammar, and parses C in the Zig bindings' tests.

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
cp -r /usr/src/tree-sitter /tmp/tree-sitter
cd /tmp/tree-sitter || fail "no sources"
zig build test -Dtest --system /usr/src/tree-sitter-packages --summary all ||
  fail "zig build test exited with $?"
