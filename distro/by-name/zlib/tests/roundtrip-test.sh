#!/bin/busybox sh

fail() {
  printf 'vm test guest failure: %s\n' "$*"
  exit 1
}

output=$(/bin/roundtrip) || fail "round trip program exited nonzero"
echo "$output" | grep -q '^zlib-roundtrip-ok version 1.3.1' ||
  fail "unexpected output: $output"
