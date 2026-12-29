// SPDX-License-Identifier: MIT

import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// Static only, so everything installed is for building against: there is no
// separate dev output.
export default /* @__PURE__ */ lib.pkg(({ env = {} }: { env?: Record<string, string> }) => ({
  name: "zlib",
  version: pin.version,
  description: "DEFLATE compression library",
  license: "Zlib",
  env,
  src: lib.source(pin),
  build: `
    ./configure --prefix=/usr --static
    make -j"$CORES"
    make DESTDIR="$out" install
  `,
}));
