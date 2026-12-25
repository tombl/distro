// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(({ m4 = pkgs.m4() }) => ({
  name: "flex",
  version: pin.version,
  description: "Generate scanners from regular expressions",
  license: "BSD-3-Clause-flex",
  src: lib.source(pin, {
    patches: [host(new URL("./patches/clone-filters.patch", import.meta.url))],
  }),
  // It writes its output through m4.
  buildDeps: [m4],
  runtimeDeps: [m4],
  cache: lib.ccache(),
  build: `
    ./configure --prefix=/usr --disable-nls --disable-shared
    make -j"$CORES"
    make DESTDIR="$out" install
  `,
}));
