// SPDX-License-Identifier: MIT

import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// Static only, so everything installed is for building against. One of its tests
// is about fork().
export default /* @__PURE__ */ lib.pkg(() => ({
  name: "npth",
  version: pin.version,
  description: "Threads of which one runs at a time, for GnuPG",
  license: "LGPL-2.1-or-later",
  src: lib.source(pin),
  cache: lib.ccache(),
  build: `
    ./configure --prefix=/usr --disable-tests
    make -j"$CORES"
    make DESTDIR="$out" install
  `,
}));
