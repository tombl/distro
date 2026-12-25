#!/bin/sh
# usage: upgrade-run.sh <from> <to> <label>; names of /tmp/up-<name> trees with /tmp/up-assets-<name>
ulimit -n 65536 2>/dev/null; exec nix develop .#checks.x86_64-linux.browser-tests-check-webkit -c env BROWSER=webkit node .amp/in/orb-backup/upgrade-test.mjs "$PWD" "/tmp/up-$1" "$(readlink "/tmp/up-assets-$1")" "/tmp/up-$2" "$(readlink "/tmp/up-assets-$2")" "/tmp/up-out-$3" > ".amp/in/orb-backup/upgrade-$3.txt" 2>&1
