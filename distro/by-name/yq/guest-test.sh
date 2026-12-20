#!/bin/busybox sh

check_version yq --version
printf 'answer: 41\n' >input.yml || fail "writing input"
yq -i '.answer += 1' input.yml || fail "updating YAML"
answer=$(yq -r '.answer' input.yml) || fail "reading YAML"
[ "$answer" = 42 ] || fail "wrong value after update"
