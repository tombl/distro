// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// The patch starts the remote shell for archives on other hosts with clone().
export default /* @__PURE__ */ lib.pkg(({ busybox = pkgs.busybox() }) => ({
  name: "cpio",
  version: pin.version,
  description: "Store and extract files in cpio and tar archives",
  // The Info manual is under the GFDL, and has cover texts.
  license: "GPL-3.0-or-later AND GFDL-1.2-invariants-or-later",
  apk: { replaces: ["busybox"] },
  src: lib.source(pin, {
    patches: [host(new URL("./patches/clone-remote-shell.patch", import.meta.url))],
  }),
  runtimeDeps: [busybox],
  cache: lib.ccache(),
  // rmt, the program for the other host, comes with tar.
  build: `
    ./configure --prefix=/usr
    make -j"$CORES"
    make DESTDIR="$out" install
    rm "$out/usr/libexec/rmt" "$out/usr/share/man/man8/rmt.8"
    rmdir "$out/usr/libexec" "$out/usr/share/man/man8"
  `,
}));
