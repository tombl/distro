#!/bin/busybox sh

fail() {
  printf 'test failed: %s\n' "$*"
  exit 1
}

mount -t devtmpfs devtmpfs /dev || fail "mounting devtmpfs failed"

[ -x /bin/basic-init ] || fail "rootfs is missing basic-init"
[ -x /bin/busybox ] || fail "rootfs is missing busybox"
busybox true || fail "executing BusyBox failed"
