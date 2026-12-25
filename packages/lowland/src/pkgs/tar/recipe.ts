// SPDX-License-Identifier: MIT

import { file } from "../../build/index.ts";
import { busybox } from "../busybox/recipe.ts";
import { bzip2 } from "../bzip2/recipe.ts";
import { patched, pkg, source } from "../lib/index.ts";
import { xz } from "../xz/recipe.ts";
import { zstd } from "../zstd/recipe.ts";
import pin from "./source.json" with { type: "json" };

export const tar = pkg(() => ({
  name: "tar",
  version: pin.version,
  description: "Store and extract files in tar archives",
  // The Info manual is under the GFDL, and has an invariant section.
  license: "GPL-3.0-or-later AND GFDL-1.3-invariants-or-later",
  // It runs these to compress, and BusyBox's gzip.
  dependencies: [busybox, bzip2, xz, zstd],
  replaces: ["busybox"],
  source: patched(source(pin), [
    file(new URL("./patches/wasm-process-clone.patch", import.meta.url)),
  ]),
  // configure refuses to run as root without this.
  env: { FORCE_UNSAFE_CONFIGURE: "1" },
  build: `
    ./configure --prefix=/ --disable-nls
    make -j$(nproc)
    make DESTDIR=/out install
  `,
}));
