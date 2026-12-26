// SPDX-License-Identifier: MIT

import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(
  ({ busybox = pkgs.busybox(), m4 = pkgs.m4(), perl = pkgs.perl() }) => ({
    name: "autoconf",
    version: pin.version,
    description: "Make configure scripts from configure.ac",
    license:
      "GPL-3.0-or-later WITH Autoconf-exception-generic-3.0 AND GFDL-1.3-no-invariants-or-later",
    src: lib.source(pin),
    buildDeps: [m4, perl],
    runtimeDeps: [busybox, m4, perl],
    build: `
    ./configure --prefix=/usr
    make -j"$CORES"
    make DESTDIR="$out" install
  `,
  }),
);
