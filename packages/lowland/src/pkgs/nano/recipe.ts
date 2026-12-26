// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(
  ({ busybox = pkgs.busybox(), ncurses = pkgs.ncurses() }) => ({
    name: "nano",
    version: pin.version,
    description: "Small text editor that shows its keys on the screen",
    // The manual is under either license.
    license: "GPL-3.0-or-later",
    src: lib.source(pin, {
      patches: [host(new URL("./patches/clone-processes.patch", import.meta.url))],
    }),
    buildDeps: [ncurses.dev],
    // Execute (^T) runs /bin/sh, and ncurses has the terminal database.
    runtimeDeps: [busybox, ncurses],
    cache: lib.ccache(),
    build: `
    ./configure --prefix=/usr --disable-libmagic
    make -j"$CORES"
    make DESTDIR="$out" install
    install -Dm644 doc/sample.nanorc "$out/etc/nanorc"
    rm -r "$out/usr/share/doc"
  `,
  }),
);
