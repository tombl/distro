#!/bin/sh
# usage: browser.sh <engine> [filter]
cd /home/user/workspace/repo
exec nix develop .#checks.x86_64-linux.browser-tests-check-$1 -c sh -c 'cd .amp/in/orb-backup/repro; exec node leftover.mjs "$@"' sh "$@" 2>/tmp/leftover-$1.err
