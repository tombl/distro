// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export const src = () =>
  lib.source(pin, {
    patches: [host(new URL("../grep/patches/no-stack-overflow-recovery.patch", import.meta.url))],
  });

export default /* @__PURE__ */ lib.pkg(({ coreutils = pkgs.coreutils() }) => ({
  name: "diffutils",
  version: pin.version,
  description: "Show and merge the differences between files",
  // The Info manual is under the GFDL.
  license: "GPL-3.0-or-later AND GFDL-1.3-no-invariants-or-later",
  apk: { replaces: ["busybox"] },
  // Both contain the same copy of Gnulib's stack overflow handler.
  src: src(),
  // diff --paginate runs pr.
  runtimeDeps: [coreutils],
  env: { PR_PROGRAM: "/usr/bin/pr" },
  cache: lib.ccache(),
  // SUBDIRS leaves out gnulib's own tests, which need mmap().
  build: `
    ./configure --prefix=/usr
    make -j"$CORES" SUBDIRS="lib src doc man"
    make DESTDIR="$out" SUBDIRS="lib src doc man" install
  `,
}));
