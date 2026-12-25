#!/bin/sh
# usage: upgrade-run.sh <from> <to> <label>; names of /tmp/up-<name> trees with /tmp/up-assets-<name>
exec nix develop .#checks.x86_64-linux.browser-tests-check-site-live -c node .amp/in/orb-backup/upgrade-diag.mjs "$PWD" "/tmp/up-$1" "$(readlink "/tmp/up-assets-$1")" "/tmp/up-$2" "$(readlink "/tmp/up-assets-$2")" "/tmp/up-out-$3" > ".amp/in/orb-backup/upgrade-$3.txt" 2>&1
