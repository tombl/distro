// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export const src = () =>
  lib.source(pin, {
    patches: [host(new URL("./patches/no-stack-overflow-recovery.patch", import.meta.url))],
  });

export default /* @__PURE__ */ lib.pkg(({ busybox = pkgs.busybox() }) => ({
  name: "grep",
  version: pin.version,
  description: "Find lines that match a pattern",
  // The Info manual is under the GFDL.
  license: "GPL-3.0-or-later AND GFDL-1.3-no-invariants-or-later",
  apk: { replaces: ["busybox"] },
  src: src(),
  // egrep and fgrep are shell scripts.
  runtimeDeps: [busybox],
  cache: lib.ccache(),
  // SUBDIRS leaves out gnulib's own tests, which need mmap().
  build: `
    ./configure --prefix=/usr
    make -j"$CORES" SUBDIRS="lib doc src"
    make DESTDIR="$out" SUBDIRS="lib doc src" install
  `,
}));
