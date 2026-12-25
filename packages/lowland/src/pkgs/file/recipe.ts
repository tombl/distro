// SPDX-License-Identifier: MIT

import { pkg, source } from "../lib/index.ts";
import { zlib } from "../zlib/recipe.ts";
import pin from "./source.json" with { type: "json" };

// file -z doesn't look inside compressed files: that part needs fork().
export const file = pkg(() => ({
  name: "file",
  version: pin.version,
  description: "Tell what kind of data a file holds",
  // COPYING is Ian Darwin's wording. Most files added since are plain BSD.
  license: "BSD-2-Clause-Darwin AND BSD-2-Clause",
  replaces: ["busybox"],
  source: source(pin),
  buildDependencies: [zlib],
  build: `
    ./configure --prefix=/ --disable-shared --enable-static --disable-libseccomp
    make -j$(nproc) pkgdatadir=/usr/share/misc
    make DESTDIR=/out pkgdatadir=/usr/share/misc install
  `,
}));
