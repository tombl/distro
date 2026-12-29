// SPDX-License-Identifier: MIT

import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(({ busybox = pkgs.busybox() }) => ({
  name: "jq",
  version: pin.version,
  description: "Read, filter and change JSON",
  // COPYING lists the parts with their own terms: decNumber (ICU), David Gay's
  // number conversion (dtoa), jv_thread.h (BSD) and the manual (CC-BY).
  // Oniguruma, the bundled regex library, is under the BSD license too.
  license: "MIT AND ICU AND dtoa AND BSD-2-Clause AND CC-BY-3.0",
  src: lib.source(pin),
  // onig-config is a shell script, about the copy of Oniguruma in there.
  outputs: { dev: { runtimeDeps: [busybox] } },
  cache: lib.ccache(),
  // jq holds the whole document in memory: 4 to 5 times the size of typical
  // JSON, and 25 times the size of arrays of small numbers.
  maxMemory: 1024 ** 3,
  build: `
    ./configure --prefix=/usr
    make -j"$CORES"
    make DESTDIR="$out" install
    mkdir -p "$dev/usr/bin"
    mv "$out/usr/include" "$out/usr/lib" "$dev/usr/"
    mv "$out/usr/bin/onig-config" "$dev/usr/bin/"
  `,
}));
