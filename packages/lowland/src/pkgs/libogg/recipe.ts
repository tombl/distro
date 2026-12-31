// SPDX-License-Identifier: MIT

import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(() => ({
  name: "libogg",
  version: pin.version,
  description: "Frame packets and streams in Ogg containers",
  license: "BSD-3-Clause",
  src: lib.source(pin),
  build: `
    ./configure --prefix=/usr
    make -j"$CORES"
    make DESTDIR="$out" install
  `,
}));
