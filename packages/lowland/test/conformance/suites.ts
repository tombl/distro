// SPDX-License-Identifier: MIT

// Three standard test suites, compiled for the guest:
//
//   libc-test  musl's own tests of its C library
//   posix      the Open POSIX Test Suite, which LTP carries
//   ltp        the Linux Test Project's system call tests
//
// /suites/index has a line for each test: how to run it, or why it can't.
//
//   run <suite>/<test> <program> <arguments>
//   compiled <suite>/<test>
//   error <suite>/<test> <the compiler's errors>

import { type Artifact, exec, file, host, merge, symlink, tree } from "../../src/build/index.ts";
import { busybox, lib } from "../../src/pkgs/index.ts";

const LIBC_TEST = {
  // Upstream has no releases.
  url: "https://repo.or.cz/libc-test.git/snapshot/63e36e934e8f2bedf645303a90b64098e2af6c8f.tar.gz",
  integrity: "sha256-FhjfwmYY+cqabiEEBOKCzNT6T+RZg0S62lwq1AZDqqg=",
};
const LTP = {
  url: "https://github.com/linux-test-project/ltp/releases/download/20260529/ltp-full-20260529.tar.xz",
  integrity: "sha256-aF2DxuNwrAkgH7eVk0Evho/gMe4okOIEtXJ/7c9R+0c=",
};

const ltp = exec({
  label: "configure ltp",
  root: tree({
    "/": lib.seed,
    "/src": lib.source(LTP, {
      patches: [host(new URL("forkless-library.patch", import.meta.url))],
    }),
    // configure needs one, though these tests use no library it could find.
    "/usr/local/bin/pkg-config": file('#!/bin/sh\n[ "$1" = --atleast-pkgconfig-version ]\n', {
      mode: 0o755,
    }),
  }),
  env: lib.BUILD_ENV,
  cwd: "/src",
  argv: [
    "sh",
    "-ec",
    `target=$(cc -print-target-triple)
./configure --build="$target" --host="$target" CC=cc AR=ar RANLIB=ranlib \\
  --without-numa --without-tirpc --without-modules --with-python=no --with-perl=no
(cd lib && sh ./gen_version.sh)
mkdir -p /out/testcases/kernel
mv lib libs include runtest /out
mv testcases/kernel/syscalls /out/testcases/kernel
mv testcases/open_posix_testsuite /out/testcases`,
  ],
});

/**
 * Compiles a suite. Its script pipes a line for each program to `compile`: the
 * program's name, then the compiler's arguments. With -c there is nothing to run.
 */
const compile = (suite: string, source: Artifact, script: string) =>
  exec({
    label: `compile ${suite}`,
    root: tree({
      "/": lib.seed,
      "/src": source,
      "/wasm-compat.h": host(new URL("wasm-compat.h", import.meta.url)),
    }),
    env: { ...lib.BUILD_ENV, suite },
    cwd: "/src",
    argv: [
      "sh",
      "-ec",
      `export bin=/out/bin errors=/tmp/errors
mkdir -p "$bin" "$errors" /tmp/lib
compile() {
  tr '\\n' '\\0' | xargs -0 -P "$CORES" -n 1 sh -c '
    set -f
    set -- $1
    name=$1
    shift
    case " $* " in *" -c "*) output=/dev/null ;; *) output=$bin/$name ;; esac
    mkdir -p "$(dirname "$bin/$name")" "$(dirname "$errors/$name")"
    cc $CFLAGS "$@" -o "$output" $LIBS 2>"$errors/$name" || rm -f "$bin/$name"
    [ "$output" != /dev/null ] || [ -s "$errors/$name" ] || echo "compiled $suite/$name" >>/tmp/compiled
  ' sh
}
# An archive that every test links with. A test that needs a file which doesn't
# compile won't link.
library() {
  (cd /tmp/lib && printf '%s\\n' "$@" | xargs -P "$CORES" -n 1 cc $CFLAGS -c) || true
  ar rcs /tmp/lib.a /tmp/lib/*.o
}
# Writes the index, from lines of a test's name, its program and any arguments.
index() {
  while read -r test program arguments; do
    if [ -f "$bin/$program" ]; then
      echo "run $suite/$test $program $arguments"
    elif [ -s "$errors/$program" ]; then
      echo "error $suite/$test $(grep -e error: -e 'undefined ' "$errors/$program" | head -n 12 | tr '\\n' ' ')"
    fi
  done
  [ ! -f /tmp/compiled ] || cat /tmp/compiled
}
${script}`,
    ],
  });

const libc_test = compile(
  "libc-test",
  lib.source(LIBC_TEST),
  `cd src
# From the suite's Makefile, with the preprocessor told the input is C.
cc -E -x c - <common/options.h.in | awk '
  /optiongroups_unistd_end/ { s = 1; next }
  !s || !NF || /^#/ { next }
  !a { a = $1; if (NF == 1) next }
  { print "#define " a " " $NF; a = "" }' >/tmp/options.h
export CFLAGS="-I/tmp -I$PWD/common -std=c99 -D_POSIX_C_SOURCE=200809L -D_FILE_OFFSET_BITS=64 -fno-builtin -frounding-math -w" LIBS=
rm common/runtest.c
library "$PWD"/common/*.c
export LIBS="/tmp/lib.a -lm"
for file in functional/*.c regression/*.c math/*.c; do
  case $file in
    *_dso.c) ;; # part of another test
    functional/tls_align.c) echo "\${file%.c} $file functional/tls_align_dso.c" ;;
    *) echo "\${file%.c} $file" ;;
  esac
done | compile
# Each of these uses everything that POSIX says a header declares. The warnings
# to ignore are about the tests themselves.
export CFLAGS="-I/tmp -I$PWD/common -std=c99 -pedantic-errors -Werror -Wno-unused -Wno-strict-prototypes -Wno-switch-bool -Wno-absolute-value -Wno-c23-extensions -D_XOPEN_SOURCE=700" LIBS=
rm api/main.c
for file in api/*.c; do echo "\${file%.c} -c $file"; done | compile
(cd "$errors" && find . -type f | sed 's,^\\./\\(.*\\),\\1 \\1,' | sort) | index >/out/index`,
);

const posix = compile(
  "posix",
  ltp,
  `cd testcases/open_posix_testsuite
export CFLAGS="-O2 -w -std=gnu99 -D_POSIX_C_SOURCE=200809L -D_XOPEN_SOURCE=700 -D_GNU_SOURCE -I$PWD/include" LIBS=
library "$PWD/lib/common.c"
export LIBS="/tmp/lib.a -lm"
cd conformance
find . -name '[0-9]*.c' | sed 's,^\\./,,' | sort | while read -r file; do
  grep -Eqw '(test_)?main' "$file" && c= || c=-c
  echo "\${file%.c} -I\${file%/*} $c $file"
done | compile
(cd "$errors" && find . -type f | sed 's,^\\./\\(.*\\),\\1 \\1,' | sort) | index >/out/index`,
);

const syscalls = compile(
  "ltp",
  ltp,
  `common="-O2 -fno-strict-aliasing -std=gnu99 -w -pthread -D_GNU_SOURCE= -D_LARGEFILE64_SOURCE -I/src/include -I/src/include/old -I/src/lib -include /wasm-compat.h"
export CFLAGS="$common -DLTPLIB" LIBS=
# newipc replaced this library, and has functions of the same names.
rm -r libs/ipc
cd testcases/kernel/syscalls
library /src/lib/*.c /src/libs/*/*.c "$PWD"/*/*_common.c
export CFLAGS="$common" LIBS="/tmp/lib.a -lm -lrt"
for file in */*.c */*/*.c; do
  grep -qw main "$file" || grep -q 'struct tst_test test' "$file" || continue
  name=\${file##*/}
  directory=\${file%/*}
  echo "\${name%.c} -I$directory -I$directory/.. -Iutils -Imallinfo $file"
done | sort -u -k 1,1 | compile
# A line of runtest/syscalls has a test's name, and the command.
awk '!/^#/ && NF > 1' /src/runtest/syscalls | sort -u -k 1,1 | index >/out/index`,
);

/** The system that the tests run in. */
export const conformance = merge(
  busybox(),
  tree({
    "/dev": tree({}),
    "/proc": tree({}),
    "/sys": tree({}),
    "/tmp": tree({}),
    "/etc/group": file("root:x:0:\nbin:x:1:\ndaemon:x:2:\nusers:x:100:\nnobody:x:65534:\n"),
    "/etc/hosts": file("127.0.0.1 localhost\n::1 localhost\n"),
    "/etc/passwd": file(
      ["root:x:0:0", "daemon:x:2:2", "bin:x:1:1", "nobody:x:65534:65534"]
        .map((user) => `${user}::/:/bin/sh\n`)
        .join(""),
    ),
    "/etc/protocols": file("ip 0 IP\nicmp 1 ICMP\ntcp 6 TCP\nudp 17 UDP\n"),
    "/etc/services": file("echo 7/tcp\nhttp 80/tcp\n"),
    "/suites/libc-test": libc_test,
    "/suites/posix": posix,
    "/suites/ltp": syscalls,
    // Where LTP looks for the programs its tests run.
    "/suites/ltp/testcases/bin": symlink("../bin"),
  }),
);
