#!/bin/busybox sh

fail() {
  printf 'vm test guest failure: %s\n' "$*"
  exit 1
}

export PATH=/bin:/sbin:/usr/bin:/usr/sbin

assert_eq() {
  [ "$1" = "$2" ] || fail "$3: expected [$2], got [$1]"
}

# identity
out=$(printf '%s' '{"b":2,"a":1}' | jq -cS '.') ||
  fail "identity filter exited nonzero"
assert_eq "$out" '{"a":1,"b":2}' "identity"

# field access
out=$(printf '%s' '{"name":"bob","age":3}' | jq -r '.name') ||
  fail "field access exited nonzero"
assert_eq "$out" 'bob' "field access"

# map/select
out=$(printf '%s' '[1,2,3,4,5,6]' | jq -c 'map(select(. % 2 == 0))') ||
  fail "map/select exited nonzero"
assert_eq "$out" '[2,4,6]' "map/select"

# string interpolation
out=$(printf '%s' '{"who":"world","n":3}' | jq -r '"hello \(.who) x\(.n)"') ||
  fail "string interpolation exited nonzero"
assert_eq "$out" 'hello world x3' "string interpolation"

# pipeline of filters
out=$(printf '%s' '{"items":[{"v":10},{"v":20},{"v":30}]}' |
  jq -c '.items | map(.v) | add') ||
  fail "pipeline exited nonzero"
assert_eq "$out" '60' "pipeline"

# an 11 MB file, which needs more than the platform's default 256 MiB
mount -t tmpfs tmpfs /tmp || fail "mounting a tmpfs failed"
seq 0 299999 | awk '{ printf "%s{\"id\": %d, \"v\": [%d, %d]}", (NR > 1 ? ", " : "["), $1, $1, $1 }
  END { print "]" }' >/tmp/large.json || fail "writing a large file failed"
size=$(wc -c </tmp/large.json)
[ "$size" -gt 11000000 ] || fail "the large file is only $size bytes"
out=$(jq -c '[length, .[-1].v[1]]' /tmp/large.json) || fail "a large file exited with $?"
assert_eq "$out" '[300000,299999]' "large file"

# invalid JSON must be rejected with nonzero exit
printf '%s' '{"broken":' | jq '.' >/dev/null 2>&1
status=$?
[ "$status" -ne 0 ] || fail "invalid JSON was accepted (exit $status)"
