// SPDX-License-Identifier: MIT

import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// Static only, so everything installed is for building against: there is no
// separate dev output.
export default /* @__PURE__ */ lib.pkg(() => ({
  name: "libyaml",
  version: pin.version,
  description: "YAML parser and emitter library",
  license: "MIT",
  src: lib.source(pin),
  build: `
    ./configure --prefix=/usr --disable-shared
    make -j"$CORES"
    make DESTDIR="$out" install
    rm "$out"/usr/lib/*.la
  `,
}));
