#!/bin/bash
# all checks on 7.4, then on wasm, one at a time
h=/home/user/workspace/repo/.amp/in/orb-backup; r=/tmp/results
[ -e $r/both.done ] && exec sleep infinity
rm -rf $r/74* $r/wasm*; for t in 74 wasm; do $h/run-checks.sh /home/user/workspace/distro-$t $t; done; touch $r/both.done; exec sleep infinity
