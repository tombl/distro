#!/bin/bash
# md.sh URL TAG: code ., open README.md, then its preview; says at which step the page dies
export AGENT_BROWSER_NAMESPACE=vsc; A="agent-browser --session base"
URL=$1 timeout 50 .amp/in/orb-backup/ws.sh 'code .' 14 /tmp/$2-0.png | grep frames
rss() { ps -eo rss,args --sort=-rss | grep 'type=renderer' | grep -v grep | head -3 | awk '{printf "%d MB  ", $1/1024}'; echo; }
alive() { timeout 8 $A eval '"alive"' || echo DEAD; rss; }
echo opened; alive
$A press Control+p >/dev/null; sleep 1; $A keyboard type 'README.md' >/dev/null; sleep 2; $A press Enter >/dev/null; sleep 8
echo readme; alive; timeout 8 $A screenshot /tmp/$2-1.png
[ -n "$3" ] || exit 0
$A press Control+Shift+v >/dev/null; sleep 8
echo preview; alive; timeout 8 $A screenshot /tmp/$2-2.png
