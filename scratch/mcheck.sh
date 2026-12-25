#!/bin/bash
# mcheck.sh: gui/memfd-test's own check, then the guest, filesystem, runner and Chromium suites, one at a time
cd /home/user/workspace/distro-memfd || exit 1
for c in basic-init-check-memfd linux-check-headers formatting basic-init-check-ramfs-fallocate lowland-check-tests-integration ltp-check-filesystem kselftests-check-kcmp runner-check-tests browser-tests-check-chromium; do
  nix build .#checks.x86_64-linux.$c -L > /tmp/mcheck-$c.log 2>&1; echo "$c exit $? $(grep -oE 'ℹ (pass|fail) [0-9]+|[0-9]+ (passed|failed)' /tmp/mcheck-$c.log | tr '\n' ' ')"
done; echo MCHECK DONE
