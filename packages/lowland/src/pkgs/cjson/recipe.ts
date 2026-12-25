// SPDX-License-Identifier: MIT

import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// Only a static library, its header and its pkg-config file.
export default /* @__PURE__ */ lib.pkg(() => ({
  name: "cjson",
  version: pin.version,
  description: "Small JSON library for C",
  license: "MIT",
  src: lib.source(pin),
  cache: lib.ccache(),
  build: `
    make -j"$CORES" static CC=cc
    install -Dm644 cJSON.h "$out/usr/include/cjson/cJSON.h"
    install -Dm644 libcjson.a "$out/usr/lib/libcjson.a"
    mkdir -p "$out/usr/lib/pkgconfig"
    sed -e 's|@CMAKE_INSTALL_FULL_LIBDIR@|/usr/lib|' -e 's|@PROJECT_VERSION@|${pin.version}|' \
      -e 's|@CMAKE_INSTALL_FULL_INCLUDEDIR@|/usr/include|' \
      library_config/libcjson.pc.in > "$out/usr/lib/pkgconfig/libcjson.pc"
  `,
}));
