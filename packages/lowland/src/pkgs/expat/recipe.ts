// SPDX-License-Identifier: MIT

import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(() => ({
  name: "expat",
  version: pin.version,
  description: "XML library, and xmlwf, which checks XML files",
  license: "MIT",
  src: lib.source(pin),
  outputs: { dev: true },
  cache: lib.ccache(),
  // xmlwf's man page is in the release. DocBook would make it again.
  build: `
    ./configure --prefix=/usr --disable-shared --without-docbook
    make -j"$CORES"
    make DESTDIR="$out" install
    rm -r "$out/usr/share/doc"
    mkdir -p "$dev/usr"
    mv "$out/usr/include" "$out/usr/lib" "$dev/usr/"
  `,
}));
