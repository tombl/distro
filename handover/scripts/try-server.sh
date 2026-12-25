#!/bin/bash
# try-server.sh NAME PORT ROOT PRELOAD|"" [node flags]: start ROOT/out/server-main.js and report.
name=$1 port=$2 root=$3 pre=$4; shift 4
log=/tmp/try-$name.log
[ -n "$pre" ] && export NODE_OPTIONS="--require $pre"
node "$@" "$root/out/server-main.js" --host 127.0.0.1 --port $port --without-connection-token --accept-server-license-terms --server-data-dir /tmp/data-$name >"$log" 2>&1 &
pid=$!
code=none
for i in $(seq 60); do
  kill -0 $pid 2>/dev/null || break
  code=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/?folder=/tmp"); [ "$code" = 200 ] && break; sleep .1
done
sleep 4
if kill -0 $pid 2>/dev/null; then alive=yes; else alive=no; fi
echo "== $name: http=$code alive-after-4s=$alive"
kill $pid 2>/dev/null; wait $pid 2>/dev/null
grep -vE '^\s*$' "$log" | head -${LINES_MAX:-25}
