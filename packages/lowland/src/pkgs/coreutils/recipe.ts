// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export const src = () =>
  lib.source(pin, {
    patches: [
      host(new URL("./patches/savewd-no-fork.patch", import.meta.url)),
      host(new URL("./patches/install-posix-spawn.patch", import.meta.url)),
      host(new URL("./patches/sort-posix-spawn.patch", import.meta.url)),
      host(new URL("./patches/split-posix-spawn.patch", import.meta.url)),
      host(new URL("./patches/timeout-posix-spawn.patch", import.meta.url)),
    ],
  });

// Every program but stdbuf, which works by loading a shared library into the
// program it runs. GNU leaves out arch and hostname unless asked, because other
// packages often have them. Here only BusyBox does.
export default /* @__PURE__ */ lib.pkg(() => ({
  name: "coreutils",
  version: pin.version,
  description: "GNU's basic commands for files, text and the shell",
  // The Info manual is under the GFDL.
  license: "GPL-3.0-or-later AND GFDL-1.3-no-invariants-or-later",
  apk: { replaces: ["busybox"] },
  src: src(),
  // The build runs as root, which configure would refuse.
  env: { FORCE_UNSAFE_CONFIGURE: "1" },
  cache: lib.ccache(),
  // stdbuf preloads a shared library. SUBDIRS leaves out gnulib's own tests,
  // which need mmap().
  build: `
    ./configure --prefix=/usr --enable-install-program=arch,hostname \
      --enable-no-install-program=stdbuf
    make -j"$CORES" SUBDIRS=.
    make DESTDIR="$out" SUBDIRS=. install
  `,
}));
