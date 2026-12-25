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
    cat > "$out/usr/lib/pkgconfig/libcjson.pc" <<END
Name: libcjson
Description: Small JSON library for C
Version: ${pin.version}
Libs: -L/usr/lib -lcjson
Cflags: -I/usr/include
END
  `,
}));
