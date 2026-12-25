#!/bin/bash
# Runs the trimmed tree on native Node: editor, extension host, search, terminal.
D=/tmp/native-data; rm -rf $D; mkdir -p $D/data/User
printf '{"chat.disableAIFeatures":true%s}' "$EXTRA" >$D/data/User/settings.json
rm -rf /tmp/h2; mkdir /tmp/h2; cd /; T=${TREE:-$HOME/vsc/native-tree}; env -u VSCODE_CLIENT_COMMAND HOME=/tmp/h2 node $T/out/server-main.js --host 127.0.0.1 --port 9899 \
  --without-connection-token --accept-server-license-terms --disable-workspace-trust --server-data-dir $D >/tmp/native-tree.log 2>&1 & s=$!
trap 'kill $s' EXIT
for i in $(seq 50); do curl -sf localhost:9899/version >/dev/null && break; sleep 0.2; done
export AGENT_BROWSER_NAMESPACE=vsc; A="agent-browser --session tree"
$A open about:blank >/dev/null; $A set viewport 1280 800 2 >/dev/null
t0=$(date +%s%N); ms() { echo $((($(date +%s%N)-t0)/1000000)); }
$A open 'http://localhost:9899/?folder=/tmp/proj&payload=%5B%5B%22openFile%22,%22vscode-remote://remote/tmp/proj/a.ts%22%5D%5D' >/dev/null
for i in $(seq 100); do p=$($A eval "document.querySelector('#status\\\\.problems')?.getAttribute('aria-label')"); case $p in *Error*) break;; esac; sleep 0.2; done
echo "problems $p after $(ms) ms"
rm -f /tmp/ptyproof; $A mouse move 640 300 >/dev/null; $A mouse down >/dev/null; $A mouse up >/dev/null
$A press 'Control+Backquote' >/dev/null; sleep 3
$A keyboard type 'tty >/tmp/ptyproof; echo $((6*7))' >/dev/null; $A press Enter >/dev/null
for i in $(seq 25); do [ -s /tmp/ptyproof ] && break; sleep 0.2; done; echo "terminal: $(cat /tmp/ptyproof 2>&1)"; sleep 1
$A eval "document.querySelector('#status\\\\.problems')?.getAttribute('aria-label')"
$A eval "JSON.stringify({canvas:[...document.querySelectorAll('.xterm canvas')].map(c=>c.width+'x'+c.height),rows:document.querySelector('.xterm-rows')?.innerText.trim().slice(0,200),squiggle:document.querySelectorAll('.squiggly-error').length,gl:!!document.createElement('canvas').getContext('webgl2')})"
$A screenshot ${SHOT:-/tmp/native-tree.png}
$A close >/dev/null
echo '== log'; grep -iE 'error|cannot find|fail' /tmp/native-tree.log | sort | uniq -c | head -20
grep -rhiE 'error|cannot find module|ENOENT' $D/data/logs | cut -c1-260 | sort | uniq -c | sort -rn | head -20
