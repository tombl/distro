// SPDX-License-Identifier: MIT

import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(() => ({
  name: "popt",
  version: pin.version,
  description: "Parse command-line options in C",
  license: "MIT",
  src: lib.source(pin),
  build: `
    ./configure --prefix=/usr
    make -j"$CORES"
    make DESTDIR="$out" install
  `,
}));
