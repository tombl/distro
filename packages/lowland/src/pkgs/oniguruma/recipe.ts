// SPDX-License-Identifier: MIT

import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// Static only, like zlib.
export default /* @__PURE__ */ lib.pkg(({ busybox = pkgs.busybox() }) => ({
  name: "oniguruma",
  version: pin.version,
  description: "Regular expression library for many character encodings",
  license: "BSD-2-Clause",
  src: lib.source(pin),
  // onig-config is a shell script.
  runtimeDeps: [busybox],
  cache: lib.ccache(),
  build: `
    ./configure --prefix=/usr --enable-posix-api
    make -j"$CORES"
    make DESTDIR="$out" install
  `,
}));
