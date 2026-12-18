#!/bin/busybox sh

# exec_creds runs as root and makes its own set-id copies under /tmp.

fail() {
  printf 'vm test guest failure: %s\n' "$*"
  echo "::vm-test::fail"
  while :; do :; done
}

export PATH=/bin:/sbin:/usr/bin:/usr/sbin

mount -t proc proc /proc || fail "mounting proc failed"
/vm-test-setup-dev-fd || fail "creating /dev/fd links failed"

exec_creds
rc=$?
[ "$rc" -eq 0 ] || fail "exec_creds exited $rc"

echo "::vm-test::pass"
while :; do :; done
