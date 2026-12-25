#!/bin/bash
# The native row: trimmed tree on this machine's Node, from the server's start.
git -C /tmp/bench checkout -q .; D=$(mktemp -d); mkdir -p $D/data/User $D/home
printf '{"chat.disableAIFeatures":true,"workbench.startupEditor":"none","terminal.integrated.gpuAcceleration":"off"}' >$D/data/User/settings.json
t=$(date +%s%N); cd /
HOME=$D/home node ~/vsc/native-tree/out/server-main.js --host 127.0.0.1 --port 9896 --without-connection-token --accept-server-license-terms --disable-workspace-trust --server-data-dir $D >/tmp/measure-server.log 2>&1 & s=$!
trap 'kill $s; rm -rf $D' EXIT
until curl -sf localhost:9896/version >/dev/null; do sleep 0.02; done; echo "server answers after $((($(date +%s%N)-t)/1000000)) ms"
export CHROME=$(ls -d ~/.agent-browser/browsers/chrome-*/chrome | tail -1)
cd /home/user/workspace/wt-node; node experiments/code/measure.mjs ${1:-chromium} "http://localhost:9896/?folder=/tmp/bench" /tmp/bench
all() { echo $1; for c in $(pgrep -P $1); do all $c; done; }
echo "server and children, PSS MB: $(for p in $(all $s); do awk '/^Pss:/{print $2}' /proc/$p/smaps_rollup 2>/dev/null; done | awk '{n+=$1} END {print int(n/1024)}')"
