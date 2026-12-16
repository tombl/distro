#!/bin/busybox sh
# shellcheck disable=SC2016,SC2034
# SC2016: the sh -c scripts expand in the child. SC2034: x only holds a
# substitution whose status is checked.
#
# Without an MMU, ash starts an external command that needs nothing from a
# shell child with posix_spawn instead of a callback clone of the whole shell.
# Every case here must behave exactly as it does through the clone: exit
# status, error messages, redirections, traps, job control and the fallback
# when the program cannot be started.

fail() {
  printf 'vm test guest failure: %s\n' "$*"
  echo "::vm-test::fail"
  while :; do :; done
}

export PATH=/bin:/sbin:/usr/bin:/usr/sbin

mount -t devtmpfs devtmpfs /dev || fail "mounting devtmpfs failed"
mkdir -p /dev/pts || fail "creating /dev/pts failed"
mount -t devpts devpts /dev/pts || fail "mounting devpts failed"
mount -t proc proc /proc || fail "mounting proc failed"
mount -t tmpfs tmpfs /tmp || fail "mounting tmpfs failed"
/vm-test-setup-dev-fd || fail "creating /dev/fd links failed"

# Each program is started by the shell, not by a builtin.
[ "$(command -v cat)" = /bin/cat ] || fail "cat is not external: $(command -v cat)"

# Exit status and signals of a simple command, a pipeline element, a command
# substitution and a redirected subshell.
/bin/false
[ $? -eq 1 ] || fail "simple command status"
sh -c 'exit 7'
[ $? -eq 7 ] || fail "simple command status 7"
sh -c 'kill -TERM $$'
[ $? -eq 143 ] || fail "signalled simple command status"
sh -c 'exit 3' | sh -c 'exit 4'
[ $? -eq 4 ] || fail "pipeline status was not the last member's"
sh -c 'set -o pipefail; /bin/false | cat'
[ $? -eq 1 ] || fail "pipefail missed a spawned member"
x=$(/bin/false)
[ $? -eq 1 ] || fail "substitution status"
(sh -c 'exit 5') >/tmp/sub
[ $? -eq 5 ] || fail "redirected subshell status"

# A program that cannot be started falls back to the shell's own exec, with
# the usual messages and statuses.
nonexistent-command 2>/tmp/err
[ $? -eq 127 ] || fail "missing command status"
grep -q 'nonexistent-command: not found' /tmp/err || fail "missing command message: $(cat /tmp/err)"
x=$(nonexistent-command 2>/dev/null)
[ $? -eq 127 ] || fail "missing command in a substitution"
nonexistent-command 2>/dev/null | cat || fail "pipeline status after a missing member"
sh -c 'set -o pipefail; nonexistent-command 2>/dev/null | cat'
[ $? -eq 127 ] || fail "missing pipeline member status"
printf 'echo no\n' >/tmp/noexec
chmod 644 /tmp/noexec
/tmp/noexec 2>/tmp/err
[ $? -eq 126 ] || fail "non-executable file status"
grep -q 'Permission denied' /tmp/err || fail "non-executable message: $(cat /tmp/err)"
mkdir -p /tmp/bin1 /tmp/bin2
printf '#!/bin/sh\necho skipped\n' >/tmp/bin1/pathcmd
chmod 644 /tmp/bin1/pathcmd
printf '#!/bin/sh\necho second\n' >/tmp/bin2/pathcmd
chmod 755 /tmp/bin2/pathcmd
[ "$(PATH=/tmp/bin1:/tmp/bin2:$PATH pathcmd)" = second ] ||
  fail "PATH search did not skip a non-executable entry"
# A script without #! runs with the shell, wherever it is started from.
printf 'echo "script $1"\n' >/tmp/script
chmod 755 /tmp/script
[ "$(/tmp/script a)" = "script a" ] || fail "script without #! as a simple command"
[ "$(/tmp/script b | cat)" = "script b" ] || fail "script without #! in a pipeline"
[ "$(/tmp/script)" = "script " ] || fail "script without #! in a substitution"

# Redirections and the environment reach the program.
/bin/echo out >/tmp/out 2>/tmp/err
[ "$(cat /tmp/out)" = out ] || fail "output redirection"
/bin/ls /nonexistent 2>&1 | grep -q nonexistent || fail "2>&1 into a pipeline"
sh -c 'echo fd5 >&5' 5>/tmp/fd5
[ "$(cat /tmp/fd5)" = fd5 ] || fail "redirection of a high descriptor"
[ "$(echo input | cat)" = input ] || fail "pipeline input"
[ "$(cat </tmp/out)" = out ] || fail "input redirection"
[ "$(FOO=prefix sh -c 'echo $FOO')" = prefix ] || fail "prefix assignment"
[ -z "${FOO+set}" ] || fail "prefix assignment leaked into the shell"
export EXPORTED=yes
[ "$(sh -c 'echo $EXPORTED' | cat)" = yes ] || fail "exported variable in a pipeline"
cd /tmp || fail "cd /tmp"
[ "$(/bin/pwd)" = /tmp ] || fail "working directory"
cd / || fail "cd /"
(cat /nonexistent-file) 2>/tmp/err
[ $? -eq 1 ] || fail "redirected subshell command status"
grep -q nonexistent-file /tmp/err || fail "redirected subshell stderr"
{
  (/bin/echo x) >/nonexistent/dir/x
  echo $? >/tmp/status
} 2>/tmp/err
[ "$(cat /tmp/status)" -eq 2 ] || fail "subshell redirection failure status $(cat /tmp/status)"
[ "$(grep -c 'nonexistent/dir' /tmp/err)" -eq 1 ] ||
  fail "subshell redirection failure reported $(grep -c 'nonexistent/dir' /tmp/err) times"
# A subshell's redirections are opened exactly once, whatever runs inside it:
# with set -C a second open of the file the first one created fails, and a
# second open of a FIFO waits for a reader that has already gone.
noclobber() {
  rm -f /tmp/noclobber
  out=$(sh -c "set -C; ($1) >/tmp/noclobber; echo status=\$?" 2>&1)
  [ "$out" = "status=$2" ] || fail "set -C ($1) >new printed [$out]"
  [ "$(cat /tmp/noclobber)" = "$3" ] ||
    fail "set -C ($1) >new wrote [$(cat /tmp/noclobber)]"
}
noclobber 'echo builtin' 0 builtin
noclobber 'X=value /bin/echo prefixed' 0 prefixed
noclobber '/bin/echo external' 0 external
noclobber 'nonexistent-command 2>/dev/null' 127 ''
rm -f /tmp/noclobber
mkfifo /tmp/fifo || fail "creating fifo failed"
for body in 'echo builtin' 'X=value /bin/echo prefixed' '/bin/echo external'; do
  cat /tmp/fifo >/tmp/fifo.out &
  reader=$!
  timeout 10 sh -c "($body) >/tmp/fifo"
  status=$?
  # After a successful write the reader sees EOF and ends by itself; if the
  # writer never opened the FIFO, the reader would wait for it forever.
  [ "$status" -eq 0 ] || kill "$reader" 2>/dev/null
  wait "$reader"
  [ "$status" -eq 0 ] || fail "($body) >fifo exited $status"
  [ "$(cat /tmp/fifo.out)" = "${body##* }" ] ||
    fail "($body) >fifo delivered [$(cat /tmp/fifo.out)]"
done
rm -f /tmp/fifo /tmp/fifo.out
exec 3>/tmp/fd3
(/bin/echo held >&3)
exec 3>&-
[ "$(cat /tmp/fd3)" = held ] || fail "exec descriptor in a subshell command"
# A descriptor opened with exec is inherited; the copy of stdout the shell
# saves (at 10 or above) while redirecting it is not.
exec 6>/tmp/fd6
/bin/ls /proc/self/fd >/tmp/fds
exec 6>&-
grep -qx 6 /tmp/fds || fail "exec descriptor not inherited: $(tr '\n' ' ' </tmp/fds)"
grep -q '^[1-9][0-9]' /tmp/fds && fail "saved descriptor leaked: $(tr '\n' ' ' </tmp/fds)"

# Traps: caught signals are reset in the program, ignored ones stay ignored,
# and no trap runs in the child.
[ "$(sh -c 'trap "echo caught" USR1; sh -c "kill -USR1 \$\$"; echo $?')" = 138 ] ||
  fail "a caught signal was not reset in the program"
[ "$(sh -c 'trap "" USR1; sh -c "kill -USR1 \$\$; echo survived"')" = survived ] ||
  fail "an ignored signal was not inherited"
[ "$(sh -c 'trap "echo bye" EXIT; /bin/echo hi; /bin/echo hi | cat; x=$(/bin/echo hi)')" = "hi
hi
bye" ] || fail "EXIT trap ran in a child"
# The shell ignores SIGQUIT for itself only: its programs get the default
# back, as in a subshell, unless trap '' QUIT asked for it to be ignored.
sigign() {
  sh -c "$1" | sed -n 's/^SigIgn:[[:space:]]*//p'
}
subshell=$(sigign '(/bin/grep SigIgn /proc/self/status); :')
case $subshell in *[0-389abAB]) ;; *) fail "SIGQUIT ignored in a subshell: $subshell" ;; esac
for cmd in '/bin/grep SigIgn /proc/self/status; :' \
  '/bin/grep SigIgn /proc/self/status | cat; :' \
  'echo "$(/bin/grep SigIgn /proc/self/status)"'; do
  [ "$(sigign "$cmd")" = "$subshell" ] ||
    fail "ignored signals of [$cmd] were $(sigign "$cmd"), in a subshell $subshell"
done
case $(sigign 'trap "" QUIT; /bin/grep SigIgn /proc/self/status; :') in
*[4-7c-fC-F]) ;;
*) fail "trap '' QUIT was not inherited" ;;
esac

# set -u, $RANDOM and command substitutions in the words: expanding in the
# parent instead of the child must not be observable.
out=$(sh -c 'set -u; /bin/echo "$nope" | cat; echo survived' 2>/dev/null)
[ "$out" = survived ] || fail "set -u error in a pipeline member reached the shell: [$out]"
a=$(sh -c 'RANDOM=1; echo $RANDOM')
b=$(sh -c 'RANDOM=1; /bin/echo $RANDOM | cat >/dev/null; echo $RANDOM')
[ "$a" = "$b" ] || fail "\$RANDOM in a pipeline member advanced the shell's generator"
[ "$(sh -c 'n=0; /bin/echo $((n += 1)) | cat >/dev/null; echo $n')" = 0 ] ||
  fail "arithmetic in a pipeline member changed the shell"
[ "$(sh -c '/bin/echo ${v=set} | cat >/dev/null; echo ${v-unset}')" = unset ] ||
  fail '${v=...} in a pipeline member changed the shell'
[ "$(sh -c 'x=abcdef; n=0; /bin/echo ${x:n=1} | cat >/dev/null; echo $n')" = 0 ] ||
  fail '${x:offset} in a pipeline member changed the shell'
[ "$(sh -c 'x=abcdef; /bin/echo ${x:1/0} | cat; echo survived=$?' 2>/dev/null)" = survived=0 ] ||
  fail '${x:1/0} in a pipeline member stopped the shell'
[ "$(sh -c 'x=abcdef; command eval "/bin/sleep 1 | /bin/echo \${x:1/0}"; jobs; echo ok' 2>/dev/null)" = ok ] ||
  fail '${x:1/0} in a pipeline member left a job behind'
# A malformed ${...} parses and only fails when expanded: in the member.
[ "$(sh -c '/bin/echo ${a b} | cat; echo survived=$?' 2>/dev/null)" = survived=0 ] ||
  fail '${a b} in a pipeline member stopped the shell'
# The second line's $LINENO, not the line of the command before.
printf 'true\n/bin/echo L=$LINENO | cat\n' >/tmp/lineno
[ "$(sh /tmp/lineno)" = L=2 ] || fail "\$LINENO in a pipeline member: $(sh /tmp/lineno)"
[ "$(
  f() { echo fn; }
  f | cat
)" = fn ] || fail "function in a pipeline"
[ "$(echo builtin | cat)" = builtin ] || fail "builtin in a pipeline"
[ "$(
  set -- a 'b c'
  /bin/echo "$@" * | cat
)" = "a b c $(echo *)" ] ||
  fail "expansion of a pipeline member"

# Job control: with set -m a foreground job leads its own process group,
# without it the program stays in the shell's.
cat >/tmp/pgrp <<'EOF'
read -r pid comm state ppid pgrp rest </proc/self/stat
[ "$pgrp" = "$$" ] && echo leader || echo member
EOF
[ "$(sh /tmp/pgrp)" = member ] || fail "a program led its own group without job control"
# Job control needs a controlling terminal: script provides one.
printf '%s\n' 'root:x:0:0:root:/root:/bin/sh' >/etc/passwd || fail "creating passwd failed"
script -q -c 'sh -c "set -m; sh /tmp/pgrp"' /tmp/typescript </dev/null >/dev/null ||
  fail "script failed"
grep -q leader /tmp/typescript ||
  fail "a set -m foreground job did not lead its own process group: $(cat /tmp/typescript)"

# Background jobs keep their own path and still report status.
/bin/sleep 0 &
wait $! || fail "background program status"
sh -c 'exit 6' &
wait $!
[ $? -eq 6 ] || fail "background program status 6"

# The fast path is taken: a COPY clone raises the wasm-spawn interrupt for the
# snapshot and again for the exec successor; posix_spawn raises none.
spawn_irqs() {
  awk '/wasm-spawn/ { n = 0; for (i = 2; i <= NF; i++) if ($i ~ /^[0-9]+$/) n += $i; print n }' /proc/interrupts
}
before=$(spawn_irqs)
[ -n "$before" ] || fail "no wasm-spawn line in /proc/interrupts"
i=0
while [ $i -lt 20 ]; do
  /bin/true
  /bin/true | /bin/cat
  : "$(/bin/true)"
  i=$((i + 1))
done
after=$(spawn_irqs)
[ $((after - before)) -lt 15 ] ||
  fail "60 spawnable commands raised $((after - before)) wasm-spawn interrupts"

echo "::vm-test::pass"
while :; do :; done
