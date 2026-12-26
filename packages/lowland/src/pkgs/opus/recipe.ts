// SPDX-License-Identifier: MIT

import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(() => ({
  name: "opus",
  version: pin.version,
  description: "Opus audio codec library",
  license: "BSD-3-Clause",
  src: lib.source(pin),
  cache: lib.ccache(),
  // The intrinsics are for Arm and x86. The extra programs are demonstrations,
  // which aren't installed.
  build: `
    ./configure --prefix=/usr --enable-custom-modes --disable-doc \\
      --disable-extra-programs --disable-intrinsics CFLAGS="-O2 -msimd128"
    make -j"$CORES"
    make DESTDIR="$out" install
  `,
}));
