#!/bin/bash
# crash.sh URL: the sequence that lost the page at 14:40Z, with the page's state and renderer memory after each step
export AGENT_BROWSER_NAMESPACE=vsc; A="agent-browser --session base"
URL=$1 timeout 60 .amp/in/orb-backup/ws.sh 'code .' 20 /tmp/c0.png | grep frames
step() { sleep $2; printf '%s %s: ' "$(date -u +%T)" "$1"; timeout 8 $A eval '"alive"' 2>&1 | tr '\n' ' '
  ps -eo rss,args --sort=-rss | grep 'type=renderer' | grep -v grep | head -2 | awk '{printf "%d MB  ", $1/1024}'
  for p in $(pgrep -f type=renderer); do awk '/VmData/{print $2}' /proc/$p/status; done 2>/dev/null | sort -n | tail -1 | awk '{printf "VmData %.2f GiB\n", $1/1048576}'; }
k() { $A press "$1" >/dev/null; }; t() { $A keyboard type "$1" >/dev/null; }
# LIMIT: raise the page's RLIMIT_DATA to this many bytes
[ -z "$LIMIT" ] || for p in $(pgrep -f type=renderer); do sudo -n prlimit --pid $p --data=$LIMIT:$LIMIT; done
step open 0
k Control+p; sleep 1; t main.ts; sleep 2; k Enter; step main.ts 10
k 'Control+`'; sleep 6; t 'node src/count.js'; k Enter; step terminal 5
k Control+Shift+f; sleep 2; t greet; k Enter; step search 5
k Control+p; sleep 1; t README.md; sleep 2; k Enter; step readme 3
k Control+Shift+v; step preview 8
step later 15
timeout 8 $A screenshot /tmp/c1.png
