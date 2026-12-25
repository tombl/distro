#!/bin/busybox sh

# openat2_test drives the openat2 syscall directly: it checks open_how size and
# reserved-field validation, the RESOLVE_* flag combinations, and path
# resolution against files it creates in the cwd and /dev/null. emptypath_test
# reopens O_PATH descriptors. No process fork, no mmap.
#
# The suite's other binaries are held out:
#   * resolve_test       - unshare(CLONE_NEWNS) + mount tmpfs; mount namespaces
#                          are not configured and tmpfs needs MMU-backed shmem.
#   * rename_attack_test - fork()s an attacker child, and fork() does not exist
#                          on wasm (see kcmp.nix).

fail() {
  printf 'vm test guest failure: %s\n' "$*"
  exit 1
}

export PATH=/bin:/sbin:/usr/bin:/usr/sbin

mount -t proc proc /proc || fail "mounting proc failed"
mount -t devtmpfs devtmpfs /dev || fail "mounting devtmpfs failed"
/vm-test-setup-dev-fd || fail "creating /dev/fd links failed"

cd /tmp || fail "cd /tmp failed"
for test in openat2_test emptypath_test; do
  "$test"
  rc=$?
  [ "$rc" -eq 0 ] || fail "$test exited $rc"
done
