// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export const src = () =>
  lib.source(pin, {
    patches: [
      host(new URL("./patches/wasm-posix-spawn.patch", import.meta.url)),
      host(new URL("./patches/pty-callback-clone.patch", import.meta.url)),
    ],
  });

// No extensions written in C, which need dynamic loading.
export default /* @__PURE__ */ lib.pkg(({ busybox = pkgs.busybox() }) => ({
  name: "gawk",
  version: pin.version,
  description: "GNU's awk, a language for processing text",
  // The Info manuals are under the GFDL, and have invariant sections.
  license: "GPL-3.0-or-later AND GFDL-1.3-invariants-or-later",
  apk: { replaces: ["busybox"] },
  src: src(),
  // system() and pipes run /bin/sh.
  runtimeDeps: [busybox],
  cache: lib.ccache(),
  build: `
    ./configure --prefix=/usr --disable-extensions
    make -j"$CORES"
    make DESTDIR="$out" install
  `,
}));
