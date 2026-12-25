#!/bin/busybox sh

# proc-cpuinfo-busy reads /proc/cpuinfo while a thread on another CPU computes
# without system calls, and fails if the read waits for that thread.

fail() {
  printf 'vm test guest failure: %s\n' "$*"
  exit 1
}

export PATH=/bin:/sbin:/usr/bin:/usr/sbin

mount -t proc proc /proc || fail "mounting proc failed"
/vm-test-setup-dev-fd || fail "creating /dev/fd links failed"

proc-cpuinfo-busy
rc=$?
[ "$rc" -eq 0 ] || fail "proc-cpuinfo-busy exited $rc"
