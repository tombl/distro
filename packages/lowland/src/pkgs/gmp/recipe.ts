// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export const patches = /* @__PURE__ */ [
  host(new URL("./patches/scanf-types.patch", import.meta.url)),
];

// Static only, like zlib. There is no assembly for WebAssembly, so this is the
// C code.
export default /* @__PURE__ */ lib.pkg(({ m4 = pkgs.m4() }) => ({
  name: "gmp",
  version: pin.version,
  description: "Library for arithmetic on large numbers",
  license: "LGPL-3.0-or-later OR GPL-2.0-or-later",
  src: lib.source(pin, { patches }),
  buildDeps: [m4],
  cache: lib.ccache(),
  build: `
    ./configure --prefix=/usr --disable-shared --enable-cxx --disable-assembly
    make -j"$CORES"
    make DESTDIR="$out" install
  `,
}));
