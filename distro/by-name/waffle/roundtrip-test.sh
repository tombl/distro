#!/bin/busybox sh

fail() {
  printf 'vm test guest failure: %s\n' "$*"
  exit 1
}

export PATH=/bin:/sbin:/usr/bin:/usr/sbin

mount -t devtmpfs devtmpfs /dev || fail "mounting devtmpfs failed"
mount -t proc proc /proc || fail "mounting proc failed"
mkdir -p /tmp || fail "could not create /tmp"

# The shell: subshells, pipelines, and an error, which is an exception.
[ "$(printf '%s\n' c a b | sort | tr '\n' ' ')" = "a b c " ] || fail "a pipeline failed"
[ "$( (exit 7) || echo "$?")" = 7 ] || fail "a subshell lost its exit status"
[ "$(sh -c 'eval "("; echo unreachable' 2>/dev/null)" = "" ] || fail "a syntax error did not end the shell"
i=0
while [ "$i" -lt 2000 ]; do
  i=$((i + 1))
done
[ "$i" -eq 2000 ] || fail "a loop counted to $i"
seq 20000 >/tmp/numbers || fail "seq failed"
[ "$(gzip -c /tmp/numbers | gunzip | sha256sum)" = "$(sha256sum </tmp/numbers)" ] ||
  fail "gzip did not give back what it was given"
[ "$(awk '{ sum += $1 } END { print sum }' /tmp/numbers)" = 200010000 ] || fail "awk added wrongly"

# Threads, locks and processes from Rust.
rust-smoke one two three || fail "rust-smoke exited with $?"
rust-smoke --spawn-from-threads || fail "rust-smoke --spawn-from-threads exited with $?"
