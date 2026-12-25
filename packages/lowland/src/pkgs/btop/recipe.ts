// SPDX-License-Identifier: MIT

import { pkg, source } from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// No GPU support, which needs dlopen(). The Makefile does what upstream's
// CMake build does, except that it always turns on libc++'s slowest checks.
export const btop = pkg(() => ({
  name: "btop",
  version: pin.version,
  description: "Resource monitor for processes, CPUs, memory, disks and networks",
  // btop's own code, and the copy of {fmt} compiled into it.
  license: "Apache-2.0 AND (MIT WITH fmt-exception)",
  source: source(pin),
  // Its archive lets a file's group write to the themes and icons.
  build: `
    sed -i 's/ -D_LIBCPP_HARDENING_MODE=[A-Z_]*//' Makefile
    make THREADS=$(nproc) GPU_SUPPORT=false VERBOSE=true
    make DESTDIR=/out PREFIX=/ install
    rm -r /out/share/doc
    chmod -R g-w /out
  `,
}));
