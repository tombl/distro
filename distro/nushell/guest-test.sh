#!/bin/busybox sh

fail() {
  printf 'nushell guest failure: %s\n' "$*"
  echo "::vm-test::fail"
  while :; do :; done
}

export PATH=/bin:/sbin:/usr/bin:/usr/sbin HOME=/root TERM=xterm
mount -t devtmpfs devtmpfs /dev || fail "mounting devtmpfs"
mkdir -p /dev/pts /root /tmp/www || fail "creating directories"
mount -t devpts devpts /dev/pts || fail "mounting devpts"
mount -t proc proc /proc || fail "mounting proc"
/vm-test-setup-dev-fd || fail "setting up file descriptors"
ip link set lo up || fail "bringing up loopback"

echo '{"value":40}' >/tmp/www/input.json
busybox httpd -p 127.0.0.1:8130 -h /tmp/www || fail "starting local HTTP server"
cat >/tmp/test.nu <<'NU'
if $nu.default-config-dir != "/root/.config/nushell" { error make {msg: "config"} }
let row = http get --raw http://127.0.0.1:8130/input.json | from json
[$row] | into sqlite /tmp/test.db -t numbers
open /tmp/test.db | query db "select value+2 as answer from numbers" | get answer.0
NU
nu -n /tmp/test.nu >/tmp/result || fail "running HTTP and SQLite pipeline"
[ "$(cat /tmp/result)" = 42 ] || fail "wrong query result"

# Interactive Nushell sets up job control even for a single external process.
# Answer the line editor's cursor-position requests on a real guest pty.
mkfifo /tmp/keys || fail "creating keyboard fifo"
script -q -c 'stty rows 24 cols 100 && nu -n --no-history && echo nu-exited' /dev/null \
  </tmp/keys >/tmp/screen 2>&1 &
session=$!
exec 3>/tmp/keys || fail "opening keyboard fifo"
prompt() {
  for _ in $(seq 1 120); do
    if [ "$(grep -Fo "$(printf '\033[6n')" /tmp/screen | wc -l)" -ge "$1" ]; then
      printf '\033[1;1R' >&3
      return
    fi
    sleep 0.1
  done
  fail "missing prompt $1: $(tail -c 600 /tmp/screen)"
}
prompt 1
printf '^sleep 30\r' >&3
for _ in $(seq 1 100); do
  pidof sleep >/dev/null && break
  sleep 0.1
done
pidof sleep >/dev/null || fail "interactive sleep did not start"
printf '\003' >&3
prompt 2
grep -q SIGINT /tmp/screen || fail "Ctrl-C did not interrupt the child"
printf '^uname -s; exit\r' >&3
wait "$session" || fail "terminal session failed"
exec 3>&-
grep -q 'Linux' /tmp/screen || fail "missing external output"
grep -q 'nu-exited' /tmp/screen || fail "interactive shell did not exit cleanly"

echo "::vm-test::pass"
while :; do :; done
