#!/bin/busybox sh

check_version fzf --version
printf 'alpha\nneedle\nomega\n' | fzf --filter=need >matches || fail "filtering"
[ "$(cat matches)" = needle ] || fail "wrong matches"
