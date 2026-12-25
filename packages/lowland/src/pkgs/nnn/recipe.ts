// SPDX-License-Identifier: MIT

import { host, tree } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// It needs a kernel with inotify.
export default /* @__PURE__ */ lib.pkg(({ ncurses = pkgs.ncurses() }) => ({
  name: "nnn",
  version: pin.version,
  description: "Small, fast file manager for the terminal",
  license: "BSD-2-Clause AND BSD-3-Clause",
  src: tree({
    "/": lib.source(pin, {
      patches: [host(new URL("./patches/posix-spawn.patch", import.meta.url))],
    }),
    // BSD's functions for walking directories, which musl leaves out.
    "/fts": lib.source({ ...pin.fts, version: "1.2.7" }),
  }),
  buildDeps: [ncurses.dev],
  // The terminal database.
  runtimeDeps: [ncurses],
  build: `
    : >fts/config.h
    cc -O2 -Ifts -DHAVE_DECL_MAX=1 -DHAVE_DIRFD=1 -c -o fts.o fts/fts.c
    make CC=cc CFLAGS_CURSES=-Ifts LDLIBS_CURSES="fts.o -lncursesw"
    make DESTDIR="$out" PREFIX=/usr install
  `,
}));
