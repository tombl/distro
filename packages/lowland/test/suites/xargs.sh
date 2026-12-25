#!/bin/sh
# SPDX-License-Identifier: MIT

# Runs xargs' own tests, which are DejaGnu scripts, without the Tcl that needs.
# Each has one call: xargs_start p|f {OPTIONS} [INPUT] [skip] ["" "COMMAND"].
#
#   xargs.sh TEST.exp

test=${1%.exp}
name=${test##*/}
xargs=/out/xargs/xargs
call=$(sed -n 's/^ *xargs_start //p' "$1" | tail -n 1)
expected=${call%% *}
case $expected in f) expected=1 ;; p) expected=0 ;; *) expected=$(echo "$expected" | tr -d '"{}') ;; esac
[ "$name" != sv-bug-20273 ] || call='p "" sv-bug-20273.xi'
rest=${call#* }
case $rest in
'"" '*) options='' rest=${rest#'"" '} ;;
*)
  # The braces around the options can hold others, as in {-i echo {} to x{}y}.
  options=$(printf '%s\n' "$rest" | sed 's/^{\(.*\)}[^}]*$/\1/')
  rest=${rest#"{$options}"}
  case $options in *'} {'*) options=${options%%'} {'*} rest=${call##*'{}'} ;; esac
  ;;
esac
# shellcheck disable=SC2086 # split what follows
set -- $rest
input=/dev/null
case $1 in *.xi) input=${test%/*/*}/inputs/$1 ;; esac
case $rest in *skip*) errors= ;; *) errors=$test.xe ;; esac

# Tcl's backslashes and double quotes, as a shell's.
export LC_ALL=C
if [ "$name" = sv-bug-20273 ]; then
  sh -c "$xargs -E2; cat" <"$input" >stdout 2>stderr
else
  options=$(printf '%s' "$options" | sed 's/{}/\\{\\}/g; s/\\\([][]\)/\1/g')
  eval "$xargs $options" <"$input" >stdout 2>stderr
fi
status=$?
sed -i 's/^.*xargs:/xargs:/' stderr
cat stderr
[ "$status" -eq "$expected" ] || {
  echo "exit status $status, not $expected"
  exit 1
}
if [ -e "$test.xo" ]; then
  diff -u "$test.xo" stdout || exit 1
elif [ -s stdout ]; then
  cat stdout
  exit 1
fi
[ -n "$errors" ] || exit 0
if [ -e "$errors" ]; then
  diff -u "$errors" stderr
else [ ! -s stderr ]; fi
