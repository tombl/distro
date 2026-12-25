#!/bin/sh
# SPDX-License-Identifier: MIT

# Compiles one suite, in a guest and natively alike:
#
#   build.sh SUITE SOURCE OUT
#
# OUT gets bin/SUITE/<program> for each program that compiled, and
# errors/SUITE/<program> with the compiler's output for each that didn't. A
# test that only has to compile is an empty file in compiled/SUITE. tests/SUITE
# has a line for each test to run: its name, the program and any arguments.
# $CC is the compiler and $CORES how many to run at once.

set -eu

suite=$1 src=$2 out=$3
export CC="${CC:-cc}" src out suite
objects=$(mktemp -d)
export objects
mkdir -p "$out/bin/$suite" "$out/errors/$suite" "$out/compiled/$suite"

# Reads lines of: <test> <arguments of the compiler>
compile() {
  # shellcheck disable=SC2016 # the inner shell expands them
  tr '\n' '\0' | xargs -0 -P "${CORES:-4}" -n 1 sh -c '
		set -f
		set -- $1
		test=$1
		shift
		case " $* " in
		*" -c "*) output=/dev/null ;;
		*) output=$out/bin/$suite/$test ;;
		esac
		errors=$out/errors/$suite/$test
		mkdir -p "${output%/*}" "${errors%/*}"
		if $CC $CFLAGS "$@" -o "$output" $LIBS >"$errors" 2>&1; then
			rm "$errors"
			if [ "$output" = /dev/null ]; then
				mkdir -p "$(dirname "$out/compiled/$suite/$test")"
				: >"$out/compiled/$suite/$test"
			fi
		fi
	' sh
}

# Compiles C files into an archive that every test links with. A test that needs
# one which doesn't compile won't link.
library() {
  # shellcheck disable=SC2086 # split the flags
  (cd "$objects" && printf '%s\n' "$@" | xargs -P "${CORES:-4}" -n 1 $CC $CFLAGS -c) || true
  ${AR:-ar} rcs "$objects/lib.a" "$objects"/*.o
}

case $suite in
libc-test)
  cd "$src/src"
  # From the suite's Makefile, with the preprocessor told the input is C.
  $CC -E -x c - <common/options.h.in | awk '
		/optiongroups_unistd_end/ { s = 1; next }
		!s || !NF || /^#/ { next }
		!a { a = $1; if (NF == 1) next }
		{ print "#define " a " " $NF; a = "" }' >"$objects/options.h"
  export CFLAGS="-I$objects -I$src/src/common -std=c99 -D_POSIX_C_SOURCE=200809L -D_FILE_OFFSET_BITS=64 -fno-builtin -frounding-math -w" LIBS=
  set --
  for file in "$src"/src/common/*.c; do
    case $file in */runtest.c) ;; *) set -- "$@" "$file" ;; esac
  done
  library "$@"
  export LIBS="$objects/lib.a -lm"
  for file in functional/*.c regression/*.c math/*.c; do
    test=${file%.c}
    case $test in
    *_dso) continue ;; # part of another test
    functional/tls_align) echo "$test $file functional/tls_align_dso.c" ;;
    *) echo "$test $file" ;;
    esac
  done | compile
  # The headers: each file uses everything that POSIX says one declares.
  # These warnings are about the tests themselves, in newer compilers.
  quiet="-Wno-unused -Wno-strict-prototypes -Wno-switch-bool -Wno-absolute-value"
  if $CC --version | grep -q clang; then quiet="$quiet -Wno-c23-extensions"; fi
  export CFLAGS="-I$objects -I$src/src/common -std=c99 -pedantic-errors -Werror $quiet -D_XOPEN_SOURCE=700" LIBS=
  for file in api/*.c; do
    [ "$file" = api/main.c ] || echo "${file%.c} -c $file"
  done | compile
  ;;
posix)
  cd "$src/testcases/open_posix_testsuite"
  export CFLAGS="-O2 -w -std=gnu99 -D_POSIX_C_SOURCE=200809L -D_XOPEN_SOURCE=700 -D_GNU_SOURCE -I$PWD/include" LIBS=
  library "$PWD/lib/common.c"
  export LIBS="$objects/lib.a -lm"
  find conformance -name '[0-9]*.c' | sort | while read -r file; do
    test=${file#conformance/}
    test=${test%.c}
    if grep -Eqw '(test_)?main' "$file"; then
      echo "$test -I${file%/*} $file"
    else
      echo "$test -I${file%/*} -c $file"
    fi
  done | compile
  ;;
ltp)
  cd "$src"
  export CFLAGS="-O2 -fno-strict-aliasing -std=gnu99 -w -pthread -D_GNU_SOURCE= -D_LARGEFILE64_SOURCE -I$src/include -I$src/include/old -I$src/lib ${LTP_CFLAGS-}" LIBS=
  set --
  for file in "$src"/lib/*.c "$src"/libs/*/*.c "$src"/testcases/kernel/syscalls/*/*_common.c; do
    # newipc replaced this library, and has functions of the same names.
    case $file in */libs/ipc/*) ;; *) set -- "$@" "$file" ;; esac
  done
  common=$CFLAGS
  CFLAGS="$CFLAGS -DLTPLIB"
  library "$@"
  export CFLAGS="$common" LIBS="$objects/lib.a -lm -lrt"
  # runtest/syscalls has a line for each test: its name, and the command.
  mkdir -p "$out/tests"
  awk '!/^#/ && NF > 1' runtest/syscalls | sort -u -k 1,1 >"$out/tests/ltp"
  for file in testcases/kernel/syscalls/*/*.c testcases/kernel/syscalls/*/*/*.c; do
    test=${file##*/}
    test=${test%.c}
    grep -qw main "$file" || grep -q 'struct tst_test test' "$file" || continue
    directory=${file%/*}
    set -- "-I$directory" "-I$directory/.." -Itestcases/kernel/syscalls/utils
    case $test in mallinfo2_*) set -- "$@" -Itestcases/kernel/syscalls/mallinfo ;; esac
    echo "$test $* $file"
  done | sort -u -k 1,1 | compile
  # The others are programs that a test runs, and compile only where it can.
  (cd "$out/errors/ltp" && for test in *; do
    awk -v test="$test" '$2 == test { found = 1 } END { exit !found }' "$out/tests/ltp" || rm -f "$test"
  done)
  mkdir -p "$out/resources"
  for directory in testcases/kernel/syscalls/*/datafiles; do
    [ ! -d "$directory" ] || cp -r "$directory" "$out/resources/"
  done
  ;;
*)
  echo "no suite $suite" >&2
  exit 1
  ;;
esac
if [ "$suite" != ltp ]; then
  mkdir -p "$out/tests"
  (cd "$out/bin/$suite" && find . -type f | sed 's,^\./\(.*\),\1 \1,' | sort) >"$out/tests/$suite"
fi
rm -r "$objects"
