// SPDX-License-Identifier: MIT

import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(() => ({
  name: "jq",
  version: pin.version,
  description: "Read, filter and change JSON",
  // COPYING lists the parts with their own terms: decNumber (ICU), David Gay's
  // number conversion (dtoa), jv_thread.h (BSD) and the manual (CC-BY).
  // Oniguruma, the bundled regex library, is under the BSD license too.
  license: "MIT AND ICU AND dtoa AND BSD-2-Clause AND CC-BY-3.0",
  src: lib.source(pin),
  cache: lib.ccache(),
  build: `
    ./configure --prefix=/usr --disable-shared --disable-docs --with-oniguruma=builtin
    make -j"$CORES"
    make DESTDIR="$out" install
  `,
}));
