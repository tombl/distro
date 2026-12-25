#!/bin/sh
# SPDX-License-Identifier: MIT

# Builds one program and what its own tests need, in its source directory:
#
#   build.sh PROGRAM
#
# In a guest, LOWLAND is set, and these are the options its recipe uses. Then
# LIST gets one line for each part of the suite that can run alone.

set -e
program=$1

# A test that hangs must not take the rest with it.
limit_tests() {
  sed -i "s/^\([A-Z_]*LOG_COMPILER *= *\)\(.*\(SHELL\|PERL\)\)/\1timeout -s KILL \$\${LIMIT:-60} \2/" "$@"
}

# The value of a variable in a makefile, one word on each line.
variable() {
  # shellcheck disable=SC2016 # make expands it
  printf 'print-variable:\n\t@printf "%%s\\n" $(%s)\n' "$2" >print.mk
  make -s --no-print-directory -C "$1" -f Makefile -f "$PWD/print.mk" print-variable
}

configure() {
  ./configure --prefix=/usr --disable-nls "$@"
}

case $program in
bash)
  if [ -n "$LOWLAND" ]; then
    cc -O2 -c bash-clone.c fork-shim.c
    configure --enable-static-link --without-bash-malloc --with-installed-readline \
      LOCAL_LIBS="./bash-clone.o ./fork-shim.o" bash_cv_pgrp_pipe=no bash_cv_wexitstatus_offset=8
  else
    configure --enable-static-link --without-bash-malloc
  fi
  make -j"$CORES"
  make recho zecho printenv xcase
  cp recho zecho printenv xcase tests
  (cd tests && ls -d run-*) | grep -vx -e run-all -e run-minimal -e run-gprof >LIST
  ;;
busybox)
  cp lowland.config changes
  if [ -z "$LOWLAND" ]; then sed -i /NOMMU/d changes; fi
  sed -i 's/^hostprogs-y.*/hostprogs-y := fixdep split-include/' scripts/basic/Makefile
  sed -i 's/^hostprogs-y.*/hostprogs-y := conf/' scripts/kconfig/Makefile
  build() { make -j"$CORES" CC=cc HOSTCC=cc AR=ar SKIP_STRIP=y "$@"; }
  build defconfig >/dev/null
  sed 's/=.*/[= ]/' changes >changed
  grep -v -f changed .config >unchanged
  cat unchanged changes >.config
  build oldconfig </dev/null >/dev/null
  build
  (cd testsuite && ls -d -- *.tests */) | sed "s/\.tests$//; s,/$,," | sort -u >LIST
  ;;
coreutils)
  FORCE_UNSAFE_CONFIGURE=1 configure --disable-acl --disable-libcap --without-selinux \
    --enable-install-program=arch,hostname --enable-no-install-program=stdbuf
  limit_tests Makefile
  make -j"$CORES" SUBDIRS=.
  make -j"$CORES" SUBDIRS=. check TESTS=
  variable . TESTS >LIST
  ;;
diffutils | grep)
  configure
  limit_tests tests/Makefile
  make -j"$CORES" SUBDIRS="lib src"
  make -j"$CORES" -C tests check TESTS=
  variable tests TESTS >LIST
  ;;
findutils)
  sed -i '/^SUBDIRS = /s/ gnulib-tests//' Makefile.in
  configure --libexecdir=/usr/libexec --localstatedir=/var
  limit_tests Makefile
  make -j"$CORES" SORT=/usr/bin/sort
  # One helper needs <error.h>, which musl does not have.
  make -k -j"$CORES" SUBDIRS=. check TESTS= || true
  # Those in find/testsuite need DejaGnu, which needs Tcl. xargs.sh runs the others.
  {
    variable . TESTS
    ls xargs/testsuite/xargs.*/*.exp
  } >LIST
  ;;
gawk)
  configure --disable-extensions
  make -j"$CORES"
  # What "make check" runs, without C extensions, MPFR and persistent memory,
  # which need dynamic loading, a library we don't link and mmap().
  for group in BASIC_TESTS UNIX_TESTS GAWK_EXT_TESTS ARRAYDEBUG_TESTS CHARSET_TESTS LOCALE_CHARSET_TESTS MACHINE_TESTS; do
    variable test $group
  done | grep -v '^$' | sort -u >LIST
  ;;
git)
  # The recipe's options. Without curl, whose tests need Apache.
  set -- prefix=/usr CC=cc AR=ar CFLAGS="-O2 $CPPFLAGS" LDFLAGS="$LDFLAGS" SHELL_PATH=/bin/sh \
    PERL_PATH=/usr/bin/perl NO_CURL=1 NO_EXPAT=1 NO_GETTEXT=1 NO_OPENSSL=1 NO_PERL=1 \
    NO_PYTHON=1 NO_REGEX=1 NO_RUST=1 NO_TCLTK=1 LINK_FUZZ_PROGRAMS=
  if [ -n "$LOWLAND" ]; then set -- "$@" NO_MMAP=1 NO_POSIX_GOODIES=1; fi
  make -j"$CORES" "$@"
  (cd t && ls t[0-9]*.sh) | sed 's/\.sh$//' >LIST
  ;;
jq)
  configure --disable-shared --disable-docs --with-oniguruma=builtin
  make -j"$CORES"
  (cd tests && ls -- *test) | grep -v '\.test$' >LIST
  ;;
make)
  configure --without-guile --disable-load --disable-dependency-tracking
  make -j"$CORES"
  # The same as "make check", but for the arguments.
  (cd tests && ls -d scripts/*/*) | sed 's,scripts/,,' >LIST
  ;;
sed)
  configure
  limit_tests Makefile
  make -j"$CORES" SUBDIRS=. dist_man_MANS=
  make -j"$CORES" SUBDIRS=. dist_man_MANS= check TESTS=
  variable . TESTS >LIST
  ;;
tar)
  FORCE_UNSAFE_CONFIGURE=1 configure
  make -j"$CORES"
  make -j"$CORES" -C tests genfile checkseekhole ckmtime atconfig atlocal
  (cd tests && sh testsuite --list) | sed -n 's/^ *\([0-9][0-9]*\): .*/\1/p' >LIST
  ;;
esac
# The compiler and its headers aren't there when the tests run. Without what these
# say, make doesn't miss them, and has nothing to build again.
find . -name "*.Po" -o -name "*.Plo" | while read -r file; do : >"$file"; done
[ -s LIST ]
