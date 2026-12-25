// SPDX-License-Identifier: MIT

import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// Only the encoder library: FFmpeg and others decode MP3 themselves.
export default /* @__PURE__ */ lib.pkg(() => ({
  name: "lame",
  version: pin.version,
  description: "MP3 encoder library",
  license: "LGPL-2.0-or-later",
  src: lib.source(pin),
  cache: lib.ccache(),
  build: `
    ./configure --prefix=/usr --disable-shared --disable-frontend \\
      --disable-decoder CFLAGS="-O3 -msimd128"
    make -j"$CORES"
    make DESTDIR="$out" install
  `,
}));
