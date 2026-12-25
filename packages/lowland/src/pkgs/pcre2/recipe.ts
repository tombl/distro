// SPDX-License-Identifier: MIT

import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// The static libraries, their headers and pcre2-config are in `dev`. pcre2grep
// starts programs for callouts with fork(), and WebAssembly has no way to run
// code made by a JIT compiler.
export default /* @__PURE__ */ lib.pkg(() => ({
  name: "pcre2",
  version: pin.version,
  description: "Perl-compatible regular expression library, pcre2grep and pcre2test",
  license: "BSD-3-Clause",
  src: lib.source(pin),
  outputs: { dev: true },
  cache: lib.ccache(),
  build: `
    ./configure --prefix=/usr --disable-shared --enable-pcre2-16 --enable-pcre2-32 \
      --disable-jit --disable-pcre2grep-callout-fork
    make -j"$CORES"
    make DESTDIR="$out" install
    rm -r "$out/usr/share/doc"
    mkdir -p "$dev/usr/bin" "$dev/usr/share/man/man1"
    mv "$out/usr/share/man/man3" "$dev/usr/share/man/"
    mv "$out/usr/share/man/man1/pcre2-config.1" "$dev/usr/share/man/man1/"
    mv "$out/usr/bin/pcre2-config" "$dev/usr/bin/"
    mv "$out/usr/include" "$out/usr/lib" "$dev/usr/"
  `,
}));
