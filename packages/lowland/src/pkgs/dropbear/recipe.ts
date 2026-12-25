// SPDX-License-Identifier: MIT

import { file, merge, tree } from "../../build/index.ts";
import { busybox } from "../busybox/recipe.ts";
import { patched, pkg, source } from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// The patch starts commands with posix_spawn(), and terminal sessions with
// clone(). localoptions.h turns off what needs fork().
export const dropbear = pkg(() => ({
  name: "dropbear",
  version: pin.version,
  description: "Small SSH server and client",
  // Besides Dropbear's own MIT: atomicio.c, loginrec.c and strlcat() are
  // BSD-2-Clause, sshpty.c is Tatu Ylonen's, and LibTomMath is Unlicense.
  // LibTomCrypt, curve25519.c and sntrup761.c are in the public domain.
  license: "MIT AND BSD-2-Clause AND SSH-short AND Unlicense",
  dependencies: [busybox],
  source: merge(
    patched(source(pin), [file(new URL("./patches/wasm-posix-spawn.patch", import.meta.url))]),
    tree({ "/localoptions.h": file(new URL("./localoptions.h", import.meta.url)) }),
  ),
  // Nothing calls daemon(), but without this answer Dropbear compiles its own,
  // which forks.
  env: { ac_cv_func_daemon: "yes" },
  build: `
    ./configure --prefix=/ --disable-zlib --disable-pam \\
      --disable-lastlog --disable-wtmp --disable-utmp --disable-loginfunc
    make -j$(nproc)
    make DESTDIR=/out install
  `,
}));
