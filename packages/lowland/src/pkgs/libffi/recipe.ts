// SPDX-License-Identifier: MIT

import { host, tree } from "../../build/value.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// A program can't make new functions, so static.c has a compiled call for
// each common type of function, and closures can't be made. -mgc lets it ask a
// function for its type.
//
// Next step, which nobody is building yet: once dlopen() and tmap() have landed
// (https://github.com/tombl/distro/pull/702), ffi_closure_alloc() can generate a
// small wasm module for each closure and load it with tmap(). GLib's GModule can
// load modules with dlopen() then, too.
//
// Static only, so everything installed is for building against.
export default /* @__PURE__ */ lib.pkg(() => ({
  name: "libffi",
  version: pin.version,
  description: "Library to call functions whose types are known only at run time",
  license: "MIT",
  src: tree({
    "/": lib.source(pin, {
      patches: [host(new URL("./patches/static-calls.patch", import.meta.url))],
    }),
    "/src/wasm/static.c": host(new URL("./static.c", import.meta.url)),
    "/src/wasm/calls.awk": host(new URL("./calls.awk", import.meta.url)),
  }),
  env: { CFLAGS: "-Os -mgc" },
  build: `
    awk -f src/wasm/calls.awk > src/wasm/calls.h
    ./configure --prefix=/usr --disable-shared --disable-docs --disable-multi-os-directory
    make -j"$CORES"
    make DESTDIR="$out" install
  `,
}));
