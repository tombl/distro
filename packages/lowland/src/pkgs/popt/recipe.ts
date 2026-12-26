// SPDX-License-Identifier: MIT

import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// Static only, so everything installed is for building against.
export default /* @__PURE__ */ lib.pkg(() => ({
  name: "popt",
  version: pin.version,
  description: "Library for parsing command-line options",
  license: "MIT",
  src: lib.source(pin),
  cache: lib.ccache(),
  build: `
    ./configure --prefix=/usr
    make -j"$CORES"
    make DESTDIR="$out" install
  `,
}));
