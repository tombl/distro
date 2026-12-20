#!/bin/busybox sh

check_version caddy version
ip link set lo up || fail "bringing up loopback"
mkdir www || fail "creating document root"
printf 'served by caddy\n' >www/index.html || fail "writing index"
caddy file-server --listen 127.0.0.1:8080 --root /tmp/www >caddy.log 2>&1 &
pid=$!
received=false
for _attempt in 1 2 3 4 5 6 7 8 9 10; do
  kill -0 "$pid" 2>/dev/null || break
  if wget -q -T 2 -O downloaded http://127.0.0.1:8080/; then
    received=true
    break
  fi
  sleep 1
done
kill "$pid" 2>/dev/null || :
wait "$pid" 2>/dev/null || :
[ "$received" = true ] || fail "HTTP request failed: $(cat caddy.log)"
cmp www/index.html downloaded || fail "HTTP response mismatch: $(cat caddy.log)"
