// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export const patches = /* @__PURE__ */ [
  host(new URL("./patches/no-fork-or-mmap.patch", import.meta.url)),
  host(new URL("./patches/thread-type.patch", import.meta.url)),
];

// Static only, like zlib.
export default /* @__PURE__ */ lib.pkg(() => ({
  name: "libuv",
  version: pin.version,
  description: "Library for asynchronous input and output",
  license: "MIT",
  src: lib.source(pin, { patches }),
  cache: lib.ccache(),
  build: `
    ./configure --prefix=/usr --disable-shared
    make -j"$CORES"
    make DESTDIR="$out" install
  `,
}));
