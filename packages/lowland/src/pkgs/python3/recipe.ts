// SPDX-License-Identifier: MIT

import { file } from "../../build/index.ts";
import { bzip2 } from "../bzip2/recipe.ts";
import { patched, pkg, source } from "../lib/index.ts";
import { ncurses } from "../ncurses/recipe.ts";
import { openssl } from "../openssl/recipe.ts";
import { readline } from "../readline/recipe.ts";
import { sqlite3 } from "../sqlite3/recipe.ts";
import { xz } from "../xz/recipe.ts";
import { zlib } from "../zlib/recipe.ts";
import pin from "./source.json" with { type: "json" };

// Extension modules are linked into the interpreter: there is no dynamic
// loading, and so no ctypes. Without mmap() there is no mmap module, no
// multiprocessing.shared_memory, and no pip, which imports mmap.
//
// Without fork(), a patch makes subprocess and multiprocessing start programs
// with posix_spawn(), and refuse the options it can't do.
export const python3 = pkg(() => ({
  name: "python3",
  version: pin.version,
  description: "General-purpose programming language with a large standard library",
  // LICENSE is the first. The rest are of what Python includes: expat and
  // HACL*, libmpdec, the Mersenne Twister, pstats, BLAKE2 and dtoa.c.
  license:
    "Python-2.0.1 AND MIT AND BSD-2-Clause AND BSD-3-Clause AND Apache-2.0 AND CC0-1.0 AND dtoa",
  // The terminal database, and OpenSSL's configuration and certificates.
  dependencies: [ncurses, openssl],
  provides: [`python=${pin.version}-r0`],
  source: patched(source(pin), [
    file(new URL("./patches/process-posix-spawn.patch", import.meta.url)),
    file(new URL("./patches/c-recursion-limit.patch", import.meta.url)),
  ]),
  buildDependencies: [bzip2, ncurses, openssl, readline, sqlite3, xz, zlib],
  maxMemory: 1024 ** 3,
  // An empty CFLAGS keeps Python's own -O3.
  env: { CFLAGS: "" },
  // ac_cv_prog_cc_g leaves out -g, for a smaller interpreter. musl has
  // posix_spawn_file_actions_addchdir_np(), and a patch uses it, but configure
  // doesn't look for it.
  build: `
    ./configure --prefix=/usr --disable-shared --with-ensurepip=no \\
      --disable-test-modules --without-mimalloc --with-openssl=/ \\
      ac_cv_prog_cc_g=no LIBREADLINE_LIBS="-lreadline -lncursesw" \\
      py_cv_module__posixsubprocess=n/a py_cv_module_mmap=n/a \\
      py_cv_module__ctypes=n/a py_cv_module__posixshmem=n/a
    echo '#define HAVE_POSIX_SPAWN_FILE_ACTIONS_ADDCHDIR_NP 1' >> pyconfig.h
    make -j$(nproc)
    make DESTDIR=/out install
  `,
}));
