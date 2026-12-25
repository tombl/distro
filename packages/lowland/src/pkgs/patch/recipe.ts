// SPDX-License-Identifier: MIT

import { pkg } from "../lib/pkg.ts";
import { source } from "../lib/source.ts";
import pin from "./source.json" with { type: "json" };

// lib.source applies patches with this, so its own source can't have any.
export default /* @__PURE__ */ pkg(() => ({
  name: "patch",
  version: pin.version,
  description: "Apply diffs to files",
  license: "GPL-3.0-or-later",
  apk: { replaces: ["busybox"] },
  src: source(pin),
  build: `
    ./configure --prefix=/usr --disable-nls
    make -j"$CORES"
    make DESTDIR="$out" install
  `,
}));
