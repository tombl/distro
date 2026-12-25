// SPDX-License-Identifier: MIT

import { host, tree } from "../../build/value.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

/** Upstream's source with our backend, which its own tests build against too. */
export const src = /* @__PURE__ */ tree({
  "/": lib.source(pin, {
    patches: [
      host(new URL("./patches/wasm32-linux.patch", import.meta.url)),
      host(new URL("./patches/closure-is-not-code.patch", import.meta.url)),
      host(new URL("./patches/test-types.patch", import.meta.url)),
    ],
  }),
  "/src/wasm/linux.c": host(new URL("./linux.c", import.meta.url)),
  "/src/wasm/stack.S": host(new URL("./stack.S", import.meta.url)),
});

// Static only, so everything installed is for building against. -fPIC lets a
// library that a program loads, such as Python's _ctypes, contain it.
export default /* @__PURE__ */ lib.pkg(() => ({
  name: "libffi",
  version: pin.version,
  description: "Library to call functions whose types are known only at run time",
  license: "MIT",
  src,
  env: { CFLAGS: "-O2 -fPIC" },
  build: `
    ./configure --prefix=/usr --disable-shared --disable-docs --disable-multi-os-directory
    make -j"$CORES"
    make DESTDIR="$out" install
  `,
}));
