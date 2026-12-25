// SPDX-License-Identifier: MIT

import { pkg, source } from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// This applies other packages' patches, so it can't have any.
export const patch = pkg(() => ({
  name: "patch",
  version: pin.version,
  description: "Apply diffs to files",
  license: "GPL-3.0-or-later",
  replaces: ["busybox"],
  source: source(pin),
  build: `
    ./configure --prefix=/ --disable-nls
    make -j$(nproc)
    make DESTDIR=/out install
  `,
}));
