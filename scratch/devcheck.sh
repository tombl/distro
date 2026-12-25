#!/bin/bash
# devcheck.sh: formatting, guest and browser suites of gui/device-gpu, then of gui/device-input, one at a time
for w in distro-gpu distro-input; do cd /home/user/workspace/$w || exit 1
for c in formatting lowland-check-tests-integration browser-tests-check-chromium browser-tests-check-firefox browser-tests-check-webkit; do
  nix build .#checks.x86_64-linux.$c -L > /tmp/dev-$w-$c.log 2>&1; echo "$w $c exit $? $(grep -oE 'ℹ (pass|fail) [0-9]+|[0-9]+ (passed|failed|flaky)' /tmp/dev-$w-$c.log | tr '\n' ' ')"
done; done; echo DEVCHECK DONE
