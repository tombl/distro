// SPDX-License-Identifier: MIT

import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// Static only, like zlib.
export default /* @__PURE__ */ lib.pkg(() => ({
  name: "expat",
  version: pin.version,
  description: "Library for reading XML as a stream",
  license: "MIT",
  src: lib.source(pin),
  cache: lib.ccache(),
  build: `
    ./configure --prefix=/usr --disable-shared --without-docbook
    make -j"$CORES"
    make DESTDIR="$out" install
    rm -r "$out/usr/share/doc"
  `,
}));
