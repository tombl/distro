#!/bin/bash
# Connects a browser to a server without Intl, WebAssembly and the inspector,
# and asks each process under it whether the limits reached it.
H=$(dirname "$(readlink -f "$0")")
"$H/like-server.sh" >/tmp/like-server.log 2>&1 & s=$!
sleep 3
export AGENT_BROWSER_NAMESPACE=vsc; A="agent-browser --session like"
$A open 'http://localhost:9888/?folder=/tmp/proj&payload=%5B%5B%22openFile%22,%22vscode-remote://remote/tmp/proj/a.ts%22%5D%5D' >/dev/null
sleep 20
limits() { tr "\0" " " </proc/$1/cmdline 2>/dev/null | grep -c like-guest-node; }
walk() { for c in $(pgrep -P $1); do
  echo "limits=$(limits $c) jitless=$(tr '\0' ' ' </proc/$c/cmdline | grep -c -- --jitless) $(tr '\0' ' ' </proc/$c/cmdline | grep -oE 'type=[a-zA-Z]+|tsserver.js|typingsInstaller.js|ServerMain|git [a-z-]+' | head -1)"; walk $c; done; }
echo "limits=$(limits $s) server"; walk $s
$A eval "document.querySelector('#status\\\\.problems')?.innerText + ' | ' + document.querySelector('#status\\\\.problems')?.getAttribute('aria-label')"
$A close >/dev/null; kill $s
