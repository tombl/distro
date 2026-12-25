#!/bin/bash
# the rest of the 7.4 checks, then wasm. site-live and clang-hello use main's headers: the new ones would recompile the guest's clang.
h=/home/user/workspace/repo/.amp/in/orb-backup; r=/tmp/results; w=/home/user/workspace
[ -e $r/both.done ] && exec sleep infinity
slow='^(browser-tests-check-site-live|clang-check-hello)$'
left() { grep -vxFf <(cut -f1 $r/$1.tsv 2>/dev/null; echo formatting; echo by-name) /tmp/checks.txt; }
l=$(left 74 | grep -vE "$slow"); [ -n "$l" ] && CHECKS="$l" $h/run-checks.sh $w/distro-74 74
l=$(left 74); [ -n "$l" ] && CHECKS="$l" $h/run-checks.sh $w/distro-74h 74
l=$(left wasm); [ -n "$l" ] && CHECKS="$l" $h/run-checks.sh $w/distro-wasm wasm
touch $r/both.done; exec sleep infinity
