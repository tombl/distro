#!/bin/bash
# Opens the workspace in Chromium, clicks the terminal and types: ws.sh 'COMMAND' SECONDS SHOT
export AGENT_BROWSER_NAMESPACE=vsc; A="agent-browser --session base"
$A close >/dev/null 2>&1
$A open about:blank >/dev/null; $A set viewport 1280 800 2 >/dev/null
$A open "${URL:-http://localhost:5590/}" >/dev/null
sleep 9; $A screenshot /tmp/ws0.png >/dev/null
$A mouse move 640 400 >/dev/null; $A mouse down >/dev/null; $A mouse up >/dev/null
$A keyboard type "$1" >/dev/null; $A press Enter >/dev/null
sleep $2; $A screenshot $3 >/dev/null
$A eval "document.title+' frames '+document.querySelectorAll('iframe').length"
$A console 2>/dev/null | grep -iE 'error|fail' | cut -c1-200 | sort | uniq -c | head
