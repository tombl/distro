// SPDX-License-Identifier: MIT

import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// Nano runs other programs with fork(). Its spell checker, linter and formatter
// are left out for that, and "Execute" (^T) does nothing.
export default /* @__PURE__ */ lib.pkg(({ ncurses = pkgs.ncurses() }) => ({
  name: "nano",
  version: pin.version,
  description: "Small text editor that shows its keys on the screen",
  // The manual is under either license.
  license: "GPL-3.0-or-later",
  src: lib.source(pin),
  buildDeps: [ncurses.dev],
  // The terminal database.
  runtimeDeps: [ncurses],
  cache: lib.ccache(),
  build: `
    ./configure --prefix=/usr --sysconfdir=/etc --disable-nls --disable-libmagic \\
      --disable-speller --disable-linter --disable-formatter
    make -j"$CORES"
    make DESTDIR="$out" install
    rm -r "$out/usr/share/doc"
  `,
}));
