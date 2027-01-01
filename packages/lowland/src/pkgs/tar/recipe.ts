// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export const src = () =>
  lib.source(pin, {
    patches: [host(new URL("./patches/wasm-process-clone.patch", import.meta.url))],
  });

export default /* @__PURE__ */ lib.pkg(
  ({ busybox = pkgs.busybox(), bzip2 = pkgs.bzip2(), xz = pkgs.xz(), zstd = pkgs.zstd() }) => ({
    name: "tar",
    version: pin.version,
    description: "Store and extract files in tar archives",
    // The Info manual is under the GFDL, and has an invariant section.
    license: "GPL-3.0-or-later AND GFDL-1.3-invariants-or-later",
    apk: { replaces: ["busybox"] },
    src: src(),
    // The compressors, with gzip from BusyBox.
    runtimeDeps: [busybox, bzip2, xz, zstd],
    // The build runs as root, which configure would refuse.
    env: { FORCE_UNSAFE_CONFIGURE: "1" },
    cache: lib.ccache(),
    build: `
    ./configure --prefix=/usr
    make -j"$CORES"
    make DESTDIR="$out" install
  `,
  }),
);
