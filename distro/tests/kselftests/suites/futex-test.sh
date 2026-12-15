#!/bin/busybox sh

# Runs a curated subset of the futex/functional kselftests as a port smoke test.
# Each selected binary must pass. A skip is a regression: this suite only
# contains tests whose platform prerequisites are deliberately supported.
#
# Other binaries still require unsupported features or rely on timing.
#   * futex_wait            - subtests use SysV shm (shmget) and a MAP_SHARED
#                             file mmap; shm is not configured and mmap is
#                             degraded here.
#   * futex_waitv           - also uses SysV shared memory and <error.h>.
#   * futex_wait_uninitialized_heap  - probes an mmap'd heap page.
#   * futex_wait_private_mapped_file - file-backed mmap plus a signal.
#   * futex_requeue         - assumes a waiter thread blocks within 10ms of
#                             pthread_create; web-worker thread spawn here can
#                             exceed that, so the requeue finds no waiter.
#   * futex_requeue_pi              } need a signal to interrupt a thread
#   * futex_requeue_pi_signal_restart} blocked in a futex syscall; signal
#                             delivery here is cooperative-only and cannot
#                             preempt a blocked syscall.

fail() {
  printf 'vm test guest failure: %s\n' "$*"
  echo "::vm-test::fail"
  while :; do :; done
}

export PATH=/bin:/sbin:/usr/bin:/usr/sbin

mount -t proc proc /proc || fail "mounting proc failed"
/vm-test-setup-dev-fd || fail "creating /dev/fd links failed"

# These binaries emit TAP both inside TEST() and for each harness case.
# Check the harness case count instead of counting duplicate "ok" lines.
run() {
  out=$("$1" 2>&1)
  rc=$?
  printf '%s\n' "$out"
  [ "$rc" -eq 0 ] || fail "$1 exited $rc"
  printf '%s\n' "$out" | grep -Eq '^not ok|# SKIP|FAIL| failed' && fail "$1 reported a failure or skip"
  printf '%s\n' "$out" | grep -Fxq "# PASSED: $2 / $2 tests passed." || fail "$1 did not run all $2 cases"
}

# A mismatched word must return EWOULDBLOCK for both FUTEX_WAIT and
# futex_waitv. The timeout suite covers waitv with both clock sources.
run futex_wait_wouldblock 2
run futex_wait_timeout 4

# A child thread blocks in FUTEX_WAIT (private) for a full second, then the
# parent's FUTEX_CMP_REQUEUE_PI must reject the mismatched source op with EINVAL
# and a following FUTEX_WAKE releases the child. This exercises cross-thread
# futex blocking, futex_wake, and the PI requeue validation path, and its
# one-second settle tolerates this platform's web-worker thread-spawn latency.
run futex_requeue_pi_mismatched_ops 1

echo "::vm-test::pass"
while :; do :; done
