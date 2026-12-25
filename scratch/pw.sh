#!/bin/sh
# pw.sh <engine> <mode>...
cd /home/user/workspace/repo; e=$1; shift
exec nix develop .#checks.x86_64-linux.browser-tests-check-$e -c sh -c 'e=$0; for m; do echo "== $e $m"; timeout ${T:-100} node .amp/in/orb-backup/pw.mjs $e $m; done' $e "$@" 2>&1 | grep -v -i "untrusted\|accept-flake"
