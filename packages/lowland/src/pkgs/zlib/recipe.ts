// SPDX-License-Identifier: MIT

import { pkg, source } from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export const zlib = pkg(() => ({
  name: "zlib",
  version: pin.version,
  description: "DEFLATE compression library",
  license: "Zlib",
  source: source(pin),
  // This configure isn't Autoconf's.
  build: `
    ./configure --prefix=/ --static
    make -j$(nproc)
    make DESTDIR=/out install
  `,
}));
