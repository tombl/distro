#!/bin/busybox sh

fail() {
  printf 'vm test guest failure: %s\n' "$*"
  exit 1
}

word=world
[ "hello $word" = "hello world" ] || fail "shell expansion failed"
[ "$((6 * 7))" -eq 42 ] || fail "shell arithmetic failed"

mkdir -p /tmp/busybox-smoke || fail "mkdir failed"
printf '%s\n' content >/tmp/busybox-smoke/source || fail "printf failed"
cp /tmp/busybox-smoke/source /tmp/busybox-smoke/copy || fail "cp failed"
read -r content </tmp/busybox-smoke/copy || fail "read failed"
[ "$content" = content ] || fail "copied file contained the wrong data"
rm /tmp/busybox-smoke/source /tmp/busybox-smoke/copy || fail "rm failed"
[ ! -e /tmp/busybox-smoke/source ] || fail "rm left its input behind"

printf '%s\n' pipeline | grep -qx pipeline || fail "pipeline failed"

substitution=$(printf '%s' command-substitution)
[ "$substitution" = command-substitution ] || fail "command substitution failed"

time -o /tmp/time-output true || fail "time failed to run a command"
grep -q '^real' /tmp/time-output || fail "time did not report resource usage"
time -o /tmp/time-failure sh -c 'exit 7'
status=$?
[ "$status" -eq 7 ] || fail "time returned command exit status $status instead of 7"

printf '%s\n' timestamped | ts -s | grep -Eq '^[0-9][0-9]:[0-9][0-9]:[0-9][0-9] timestamped$' ||
  fail "ts did not timestamp its input"

# The shared line reader stops at the first NUL or LF (including empty
# records), except for sort -z where only NUL counts. EOF ends a partial
# record. Keep binary comparisons out of shell command substitutions.
(
  cd /tmp/busybox-smoke || exit 1
  printf 'a\000\000b\n\nc' >input
  printf '1:a\n2:\n3:b\n4:\n5:c\n' >expected
  grep -n '^' input >actual && cmp actual expected || fail "grep record boundaries"
  printf 'b\na\000a\000\000c\000b' >input
  printf '\000a\000b\000b\na\000c\000' >expected
  sort -z input >actual && cmp actual expected || fail "sort -z record boundaries"

  # Context takes ownership of previously read lines. Reusing that storage
  # for the next record would overwrite either 'one' or 'two'.
  printf 'unused\none\ntwo\nhit\nafter\nunused\n' >input
  printf 'one\ntwo\nhit\nafter\n' >expected
  grep -B2 -A1 hit input >actual && cmp actual expected || fail "grep context"

  # Split a word across the block boundary, and end with an unterminated line.
  printf '%8191sab\tcd\nxy' '' >input
  [ "$(wc -l <input)" = 1 ] || fail "wc newlines"
  [ "$(wc -c <input)" = 8199 ] || fail "wc bytes"
  wc -lwmcL <input >actual || fail "wc failed"
  read -r lines words chars bytes width <actual || fail "wc output"
  [ "$lines $words $chars $bytes $width" = "1 3 8199 8199 8202" ] || fail "wc mixed counts"
  grep -q 'ab.*cd$' input || fail "grep long line"
  : >input
  grep -c '^' input >actual
  [ "$?" = 1 ] && [ "$(cat actual)" = 0 ] || fail "grep empty file"
  [ "$(wc -l <input)" = 0 ] || fail "wc empty file"
) || fail "text processing"
