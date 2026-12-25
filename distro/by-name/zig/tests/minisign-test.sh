#!/bin/busybox sh
# Builds minisign, a C program on a Zig library, and signs with it.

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
cp -r /usr/src/minisign /tmp/minisign
cd /tmp/minisign || fail "no sources"
zig build -Dwithout-libsodium -Dstatic -Doptimize=safe --summary all || fail "zig build exited with $?"
minisign=/tmp/minisign/zig-out/bin/minisign

cd /tmp || fail "no /tmp"
cp /usr/src/message .
$minisign -V -p /usr/src/key.pub -x /usr/src/message.minisig -m message || fail "a good signature was refused"
$minisign -G -W -p new.pub -s new || fail "making a key exited with $?"
$minisign -S -s new -m message || fail "signing exited with $?"
$minisign -V -p new.pub -m message || fail "its own signature was refused"
echo >>message
if $minisign -V -p new.pub -m message; then fail "a changed message was accepted"; fi
