// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(({ busybox = pkgs.busybox() }) => ({
  name: "m4",
  version: pin.version,
  description: "GNU's macro processor, which Autoconf is written in",
  // The Info manual is under the GFDL.
  license: "GPL-3.0-or-later AND GFDL-1.3-no-invariants-or-later",
  src: lib.source(pin, {
    patches: [host(new URL("./patches/no-stack-overflow-recovery.patch", import.meta.url))],
  }),
  // syscmd() and esyscmd() run /bin/sh.
  runtimeDeps: [busybox],
  cache: lib.ccache(),
  build: `
    ./configure --prefix=/usr --disable-nls
    make -j"$CORES" SUBDIRS="lib src doc"
    make DESTDIR="$out" SUBDIRS="lib src doc" install
  `,
}));
