// SPDX-License-Identifier: MIT

import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// Static only, like zlib.
export default /* @__PURE__ */ lib.pkg(() => ({
  name: "oniguruma",
  version: pin.version,
  description: "Regular expression library for many character encodings",
  license: "BSD-2-Clause",
  src: lib.source(pin),
  cache: lib.ccache(),
  build: `
    ./configure --prefix=/usr --disable-shared --enable-posix-api
    make -j"$CORES"
    make DESTDIR="$out" install
  `,
}));
