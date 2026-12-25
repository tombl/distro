#!/bin/bash
# mem.sh URL OUT: crash.sh's steps with the tab's limit raised; keeps the tab's smaps and thread names after each step
export AGENT_BROWSER_NAMESPACE=vsc; A="agent-browser --session base"; O=$2; mkdir -p $O; rm -f $O/*
tab() { for p in $(pgrep -f type=renderer); do echo "$(awk '/VmData/{print $2}' /proc/$p/status) $p"; done | sort -n | tail -1 | cut -d' ' -f2; }
snap() { p=$(tab); cat /proc/$p/smaps >$O/$1.smaps; cat /proc/$p/task/*/comm | sort | uniq -c | sort -rn >$O/$1.threads; grep -E 'VmData|VmRSS|VmSize|Threads' /proc/$p/status >$O/$1.status; echo "$(date -u +%T) $1 $(paste -sd' ' $O/$1.status)"; $A screenshot $O/$1.png >/dev/null; }
k() { $A press "$1" >/dev/null; }; t() { $A keyboard type "$1" >/dev/null; }
$A close >/dev/null 2>&1; $A open about:blank >/dev/null; $A set viewport 1280 800 2 >/dev/null; $A open $1 >/dev/null; sleep 9
sudo -n prlimit --pid $(tab) --data=68719476736:68719476736; snap 0-shell
$A mouse move 640 400 >/dev/null; $A mouse down >/dev/null; $A mouse up >/dev/null; t 'code .'; k Enter; sleep 20; snap 1-code
k Control+p; sleep 1; t main.ts; sleep 2; k Enter; sleep 12; snap 2-main
k 'Control+`'; sleep 6; t 'ps -o pid,ppid,vsz,rss,stat,args 2>/dev/null | cut -c1-110 || ps'; k Enter; sleep 4; snap 3-terminal
k Control+Shift+f; sleep 2; t greet; k Enter; sleep 5; snap 4-search
k Control+p; sleep 1; t README.md; sleep 2; k Enter; sleep 6; snap 5-readme
echo finished
