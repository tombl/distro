#!/bin/sh
# SPDX-License-Identifier: MIT

# Runs tests one after another, in a guest and natively alike. Each line of
# standard input is a suite, a test's name, its program and any arguments.
#
#   @ start <suite>/<test>
#   | <the end of its output>
#   @ end <exit status> <seconds>
#
# The host stops the machine if a test makes this stall.

suites=/suites
export LTPROOT=$suites LTP_COLORIZE_OUTPUT=n LTP_DEV=/dev/vdb LTP_DEV_FS_TYPE=ext2
export LTP_RUNTIME_MUL=0.05 TMPDIR=/tmp/test KCONFIG_SKIP_CHECK=1
# LTP then doesn't check how late a sleep ends, only that it isn't early.
export LTP_VIRT_OVERRIDE=lowland
export PATH="$suites/bin/ltp:$PATH"

# Where LTP looks for the programs its tests run.
mkdir -p $suites/testcases
ln -sf ../bin/ltp $suites/testcases/bin

# Whether a process that a test started is still there.
leftover() {
  for process in /proc/[0-9]*; do
    case $present in *" ${process#/proc/} "*) continue ;; esac
    [ ! -r "$process/stat" ] || return 0
  done
  return 1
}

# Undoes what a test left behind, so that it can't fail the next.
clean() {
  for process in /proc/[0-9]*; do
    case $present in
    *" ${process#/proc/} "*) ;;
    *) kill -9 "${process#/proc/}" 2>/dev/null ;;
    esac
  done
  while read -r _ path _; do
    case $path in /tmp/test*) umount -l "$path" ;; esac
  done </proc/mounts
  for loop in /sys/block/loop*/loop; do
    [ ! -d "$loop" ] || (loop=${loop%/loop} && losetup -d "/dev/${loop##*/}")
  done
}

present=" $$ "
for process in /proc/[0-9]*; do present="$present${process#/proc/} "; done

while read -r suite test program arguments; do
  echo "@ start $suite/$test"
  cd /
  rm -rf /tmp/* /dev/shm/*
  mkdir -m 1777 /tmp/test
  cd /tmp/test || exit 1
  [ "$suite" != ltp ] || cp -r $suites/resources/. .
  read -r started _ </proc/uptime
  # shellcheck disable=SC2086 # split the arguments
  timeout -s KILL "${LIMIT:-30}" "$suites/bin/$suite/$program" $arguments </dev/null >/tmp/output 2>&1
  status=$?
  read -r ended _ </proc/uptime
  clean
  tail -c 3000 /tmp/output | tr -cd '\11\12\40-\176' | sed 's/^/| /'
  echo
  echo "@ end $status $started $ended"
  # A thread that loops without system calls survives SIGKILL, and slows or
  # hangs what comes after it. The host starts another machine for the rest.
  if [ "$status" = 137 ] && leftover && sleep 1 && leftover; then break; fi
done
echo "@ done"
