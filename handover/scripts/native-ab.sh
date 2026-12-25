#!/bin/bash
# native-ab.sh TREE SETTINGS(0|1) VIEWPORT(0|1) HOMEDIR : seconds until TypeScript reports the error
D=$(mktemp -d); mkdir -p $D/data/Machine
[ -f "$2" ] && cp "$2" $D/data/Machine/settings.json
[ -d "$5" ] && cp -r "$5" $D/data/User
cd /; HOME=$4 node $1/out/server-main.js --host 127.0.0.1 --port 9897 --without-connection-token --accept-server-license-terms --server-data-dir $D >/tmp/ab.log 2>&1 & s=$!
trap 'kill $s; rm -rf $D' EXIT
for i in $(seq 50); do curl -sf localhost:9897/version >/dev/null && break; sleep 0.2; done
export AGENT_BROWSER_NAMESPACE=vsc; A="agent-browser --session ab$$"
$A open about:blank >/dev/null; [ $3 = 1 ] && $A set viewport 1280 800 2 >/dev/null
$A open 'http://localhost:9897/?folder=/tmp/proj&payload=%5B%5B%22openFile%22,%22vscode-remote://remote/tmp/proj/a.ts%22%5D%5D' >/dev/null
b=$(date +%s); p=
while [ $(($(date +%s)-b)) -lt 11 ]; do p=$($A eval "document.querySelector('#status\\\\.problems')?.getAttribute('aria-label')"); case $p in *'"No'*|null) ;; *) break;; esac; sleep 0.3; done
$A screenshot ${SHOT:-/tmp/ab.png} >/dev/null
echo "text: $($A eval "[...document.querySelectorAll('.monaco-dialog-box,.notification-toast,.part.banner')].map(e=>e.innerText).join(' | ')")"
r=$($A eval "new Promise(d=>{let n=0,t=performance.now();const f=()=>{n++;performance.now()-t<1000?requestAnimationFrame(f):d(n)};requestAnimationFrame(f);setTimeout(()=>d('raf '+n),1500)}).then(n=>n+' frames, '+document.visibilityState+', focus '+document.hasFocus())")
echo "settings=$2 viewport=$3 home=$4 -> $p after $(($(date +%s)-b)) s; $r"
$A close >/dev/null
