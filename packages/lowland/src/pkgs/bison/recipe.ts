// SPDX-License-Identifier: MIT

import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(({ m4 = pkgs.m4() }) => ({
  name: "bison",
  version: pin.version,
  description: "Generate parsers from grammars",
  // The Info manual is under the GFDL.
  license: "GPL-3.0-or-later AND GFDL-1.3-no-invariants-or-later",
  src: lib.source(pin),
  // Its output comes from m4 macros, which it runs m4 on.
  buildDeps: [m4],
  runtimeDeps: [m4],
  cache: lib.ccache(),
  build: `
    ./configure --prefix=/usr --disable-nls
    make -j"$CORES"
    make DESTDIR="$out" install
  `,
}));
