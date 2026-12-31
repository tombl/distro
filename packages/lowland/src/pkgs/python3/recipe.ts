// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// Extension modules are linked into the interpreter, which is a static program,
// so there is no ctypes. Without mmap() there is no mmap module, no
// multiprocessing.shared_memory, and no pip, which imports mmap.
//
// Without fork(), a patch makes subprocess and multiprocessing start
// programs with posix_spawn(), and refuse the options it can't do.
export default /* @__PURE__ */ lib.pkg(
  ({
    zlib = pkgs.zlib(),
    bzip2 = pkgs.bzip2(),
    xz = pkgs.xz(),
    sqlite3 = pkgs.sqlite3(),
    readline = pkgs.readline(),
    ncurses = pkgs.ncurses(),
    openssl = pkgs.openssl(),
    busybox = pkgs.busybox(),
  }) => ({
    name: "python3",
    version: pin.version,
    description: "General-purpose programming language with a large standard library",
    // LICENSE is the first. The rest are of what Python includes: expat and
    // HACL*, libmpdec, the Mersenne Twister, pstats, BLAKE2 and dtoa.c, and of
    // readline, which it links.
    license:
      "Python-2.0.1 AND MIT AND BSD-2-Clause AND BSD-3-Clause AND Apache-2.0 AND CC0-1.0 AND " +
      "dtoa AND GPL-3.0-or-later",
    src: lib.source(pin, {
      patches: [
        host(new URL("./patches/process-posix-spawn.patch", import.meta.url)),
        host(new URL("./patches/c-recursion-limit.patch", import.meta.url)),
      ],
    }),
    buildDeps: [zlib, bzip2.dev, xz.dev, sqlite3.dev, readline, ncurses.dev, openssl.dev],
    // The terminal database, and OpenSSL's configuration and certificates.
    runtimeDeps: [ncurses, openssl],
    // python3-config is a shell script.
    outputs: { dev: { runtimeDeps: [busybox] } },
    apk: { provides: [`python=${pin.version}-r0`] },
    cache: lib.ccache(),
    maxMemory: 1024 ** 3,
    // An empty CFLAGS keeps Python's own -O3.
    env: { CFLAGS: "" },
    // Python's own tests are 16 MB, and a separate package in Alpine and Debian.
    // So is pip, which ensurepip would unpack. ac_cv_prog_cc_g leaves out -g,
    // for a smaller interpreter. mimalloc gets its memory from mmap().
    build: `
    ./configure --prefix=/usr --with-ensurepip=no --disable-test-modules \
      --without-mimalloc --with-openssl=/usr \
      ac_cv_prog_cc_g=no LIBREADLINE_LIBS="-lreadline -lncursesw" \
      py_cv_module__posixsubprocess=n/a py_cv_module_mmap=n/a \
      py_cv_module__ctypes=n/a py_cv_module__posixshmem=n/a
    # musl has it, and the patch uses it, but configure doesn't look.
    echo '#define HAVE_POSIX_SPAWN_FILE_ACTIONS_ADDCHDIR_NP 1' >> pyconfig.h
    make -j"$CORES"
    make DESTDIR="$out" install
    # python3-config, and the headers and library for embedding Python.
    lib=usr/lib/python${pin.version.split(".", 2).join(".")}
    mkdir -p "$dev/usr/bin" "$dev/$lib"
    mv "$out/$lib"/config-* "$dev/$lib/"
    mv "$out"/usr/bin/python*-config "$dev/usr/bin/"
    mv "$out/usr/include" "$dev/usr/"
    mv "$out"/usr/lib/*.a "$out/usr/lib/pkgconfig" "$dev/usr/lib/"
  `,
  }),
);
