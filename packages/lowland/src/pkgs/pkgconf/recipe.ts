// SPDX-License-Identifier: MIT

import { pkg, source } from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// Only for building other packages. The compiler already searches /include and
// /lib, so flags that name them are left out.
export const pkgconf = pkg(() => ({
  name: "pkgconf",
  version: pin.version,
  description: "Look up compiler and linker flags for libraries",
  license: "ISC",
  source: source(pin),
  build: `
    ./configure --prefix=/ --disable-shared \\
      --with-pkg-config-dir=/lib/pkgconfig:/share/pkgconfig \\
      --with-system-includedir=/include --with-system-libdir=/lib
    make -j$(nproc) pkgconf
    install -Dm755 pkgconf /out/bin/pkgconf
    ln -s pkgconf /out/bin/pkg-config
  `,
}));
