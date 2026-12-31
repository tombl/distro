// SPDX-License-Identifier: MIT

import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(() => ({
  name: "nettle",
  version: pin.version,
  description: "Cryptographic primitives and public-key algorithms",
  license: "GPL-2.0-or-later OR LGPL-3.0-or-later",
  src: lib.source(pin),
  cache: lib.ccache(),
  // Build Hogweed too, using the copy of mini-GMP shipped with Nettle.
  build: `
    ./configure --prefix=/usr --enable-mini-gmp --disable-documentation
    # configure appends -ggdb3 even when CFLAGS is set.
    make -j"$CORES" CFLAGS=-O2 libnettle.a libhogweed.a
    make DESTDIR="$out" install-here
  `,
}));
