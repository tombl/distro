// SPDX-License-Identifier: MIT

import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// The static library for 8-bit characters, its headers and pcre2-config are in
// `dev`. pcre2grep starts programs for callouts with fork(), and WebAssembly
// has no way to run code made by a JIT compiler.
export default /* @__PURE__ */ lib.pkg(() => ({
  name: "pcre2",
  version: pin.version,
  description: "Perl-compatible regular expression library and test program",
  license: "BSD-3-Clause",
  src: lib.source(pin),
  outputs: { dev: true },
  cache: lib.ccache(),
  build: `
    ./configure --prefix=/usr --disable-shared --disable-jit \
      --disable-pcre2grep-callout-fork
    make -j"$CORES"
    make DESTDIR="$out" install
    rm -r "$out/usr/share"
    mkdir -p "$dev/usr/bin"
    mv "$out/usr/bin/pcre2-config" "$dev/usr/bin/"
    mv "$out/usr/include" "$out/usr/lib" "$dev/usr/"
  `,
}));
