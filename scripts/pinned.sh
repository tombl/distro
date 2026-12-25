#!/bin/bash
# distro#564 with its real pin: one check at a time.
cd "$1"
for c in lowland-check-tests-integration linux-check-headers formatting runner-check-tests basic-init-check-wallclock basic-init-check-timer browser-tests-check-chromium browser-tests-check-firefox browser-tests-check-webkit; do s=$SECONDS; nix build --no-link -L .#checks.x86_64-linux.$c >/tmp/pinned-$c.log 2>&1 && r=PASS || r=FAIL; echo "$c $r $((SECONDS-s))s"; done; echo PINNED DONE
