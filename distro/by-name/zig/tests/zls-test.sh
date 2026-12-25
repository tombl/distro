#!/bin/busybox sh
# Builds a language server from source, as its users do, and edits a file with it.

fail() {
  printf 'vm test guest failure: %s\n' "$*"
  exit 1
}

export PATH=/bin:/sbin:/usr/bin:/usr/sbin HOME=/tmp/home
mkdir -p /tmp
for fs in dev:devtmpfs proc:proc; do
  mountpoint -q "/${fs%:*}" || mount -t "${fs#*:}" none "/${fs%:*}" || fail "mounting /${fs%:*} failed"
done

mount -t tmpfs tmpfs /tmp || fail "mounting /tmp failed"
mkdir -p "$HOME"
cp -r /usr/src/zls /tmp/zls
cd /tmp/zls || fail "no sources"
zig build --system /usr/src/zls-packages --summary all || fail "zig build exited with $?"
zls=/tmp/zls/zig-out/bin/zls
[ "$($zls --version)" = 0.17.1 ] || fail "wrong version"

send() {
  printf 'Content-Length: %d\r\n\r\n%s' ${#1} "$1"
}
# Waits for the reply to a request before sending the next.
await() {
  for _ in $(seq 300); do
    grep -q "\"id\":$1,\"result\"" /tmp/replies && return
    sleep 0.1
  done
}
document='"textDocument":{"uri":"file:///tmp/a.zig"}'

cd /tmp || fail "no /tmp"
: >replies
{
  send '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"processId":null,"rootUri":null,"capabilities":{}}}'
  await 1
  send '{"jsonrpc":"2.0","method":"initialized","params":{}}'
  send '{"jsonrpc":"2.0","method":"textDocument/didOpen","params":{"textDocument":{"uri":"file:///tmp/a.zig","languageId":"zig","version":1,"text":"fn answer() u8 {\n  return 42;\n}\npub fn main() void { _ = answer(); }\n"}}}'
  send '{"jsonrpc":"2.0","id":2,"method":"textDocument/documentSymbol","params":{'"$document"'}}'
  await 2
  send '{"jsonrpc":"2.0","id":3,"method":"textDocument/definition","params":{'"$document"',"position":{"line":3,"character":27}}}'
  await 3
  send '{"jsonrpc":"2.0","id":4,"method":"shutdown"}'
  await 4
  send '{"jsonrpc":"2.0","method":"exit"}'
} | $zls >replies 2>errors || fail "zls exited with $?: $(tail -n 20 errors)"

grep -q '"name":"answer","detail":"fn answer() u8"' replies || fail "no symbols: $(cat replies)"
# From the call on the last line to the name on the first.
grep -q '"id":3,"result":{"uri":"file:///tmp/a.zig","range":{"start":{"line":0,"character":3}' replies ||
  fail "no definition: $(cat replies)"
