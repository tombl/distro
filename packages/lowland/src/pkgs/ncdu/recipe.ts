// SPDX-License-Identifier: MIT

import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(
  ({ ncurses = pkgs.ncurses(), pkgconf = pkgs.pkgconf() }) => ({
    name: "ncdu",
    version: pin.version,
    description: "Browse directories by the disk space they use",
    license: "MIT",
    src: lib.source(pin),
    buildDeps: [ncurses.dev, pkgconf],
    // The terminal database.
    runtimeDeps: [ncurses],
    cache: lib.ccache(),
    build: `
    ./configure --prefix=/usr
    make -j"$CORES"
    make DESTDIR="$out" install
  `,
  }),
);
