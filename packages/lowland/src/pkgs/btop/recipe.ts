// SPDX-License-Identifier: MIT

import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// No GPU support, which needs dlopen(). The Makefile does what upstream's
// CMake build does, except that it always turns on libc++'s slowest checks.
export default /* @__PURE__ */ lib.pkg(() => ({
  name: "btop",
  version: pin.version,
  description: "Resource monitor for processes, CPUs, memory, disks and networks",
  // btop's own code, and the copy of {fmt} compiled into it.
  license: "Apache-2.0 AND (MIT WITH fmt-exception)",
  src: lib.source(pin),
  cache: lib.ccache(),
  build: `
    sed -i 's/ -D_LIBCPP_HARDENING_MODE=[A-Z_]*//' Makefile
    make THREADS="$CORES" GPU_SUPPORT=false VERBOSE=true
    make DESTDIR="$out" PREFIX=/usr install
    rm -r "$out/usr/share/doc"
  `,
}));
