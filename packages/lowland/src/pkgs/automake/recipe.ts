// SPDX-License-Identifier: MIT

import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(({ autoconf = pkgs.autoconf() }) => ({
  name: "automake",
  version: pin.version,
  description: "Make Makefile.in files from Makefile.am",
  license: "GPL-2.0-or-later AND GPL-3.0-or-later AND FSFAP AND GFDL-1.3-no-invariants-or-later",
  src: lib.source(pin),
  buildDeps: [autoconf],
  runtimeDeps: [autoconf],
  build: `
    ./configure --prefix=/usr
    make -j"$CORES"
    make DESTDIR="$out" install
  `,
}));
