#!/bin/sh
# usage: spawn-bench2.sh <browser> <rounds>
BROWSER=$1 ROUNDS=$2 VARIANTS=$PWD/.amp/in/orb-backup/sw-variants exec nix develop .#checks.x86_64-linux.browser-tests-check-$1 -c node .amp/in/orb-backup/spawn-bench.mjs "$PWD" /tmp/up-main "$(readlink /tmp/up-assets-main)" /tmp/up-fix "$(readlink /tmp/up-assets-fix)" /tmp/up-out-bench-$1 > .amp/in/orb-backup/spawn-$1.txt 2>&1
