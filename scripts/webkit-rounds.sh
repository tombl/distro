#!/usr/bin/env bash
# #163 + #608 against wasm + #613, alternating; one log per run in /tmp/wk
W=/home/user/workspace/wt; S=$(dirname "$0"); mkdir -p /tmp/wk
"$S"/webkit.sh base $W/distro > /tmp/wk/suite-without.log 2>&1
"$S"/webkit.sh fc $W/distro109 > /tmp/wk/suite-with.log 2>&1
for r in 1 2; do
  "$S"/webkit.sh base $W/distro --timeout=90000 --repeat-each=15 reopen15.spec.js > /tmp/wk/reopen-without-$r.log 2>&1
  "$S"/webkit.sh fc $W/distro109 --timeout=90000 --repeat-each=15 reopen15.spec.js > /tmp/wk/reopen-with-$r.log 2>&1
done
echo done > /tmp/wk/finished
