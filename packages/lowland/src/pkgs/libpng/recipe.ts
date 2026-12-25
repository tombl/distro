// SPDX-License-Identifier: MIT

import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// Static only, like zlib, which linking it needs too.
export default /* @__PURE__ */ lib.pkg(({ zlib = pkgs.zlib() }) => ({
  name: "libpng",
  version: pin.version,
  description: "Library for reading and writing PNG images",
  license: "libpng-2.0",
  src: lib.source(pin),
  buildDeps: [zlib],
  runtimeDeps: [zlib],
  cache: lib.ccache(),
  build: `
    ./configure --prefix=/usr --disable-shared
    make -j"$CORES"
    make DESTDIR="$out" install
  `,
}));
