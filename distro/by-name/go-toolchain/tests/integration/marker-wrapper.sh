#!/bin/busybox sh

# The VM test harness on this branch decides by console markers, so this
# wrapper turns the test binary's exit status into one. It is the only
# harness-specific piece of the suite: once the harness decides by the test's
# exit status, package.nix boots the test binary as init directly.

/bin/go-integration.test -test.v
status=$?
if [ "$status" -eq 0 ]; then
  echo "::vm-test::pass"
else
  echo "::vm-test::fail: go-integration.test exited $status"
fi
while :; do :; done
