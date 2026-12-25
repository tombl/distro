// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(
  ({ ncurses = pkgs.ncurses(), readline = pkgs.readline() }) => ({
    name: "rlwrap",
    version: pin.version,
    description: "Add line editing and history to a command",
    license: "GPL-2.0-or-later",
    src: lib.source(pin, {
      patches: [host(new URL("./patches/posix-spawn.patch", import.meta.url))],
    }),
    buildDeps: [readline],
    // The terminal database.
    runtimeDeps: [ncurses],
    cache: lib.ccache(),
    // The filters it installs also need Perl or Python.
    build: `
      ./configure --prefix=/usr --without-libptytty
      make -j"$CORES"
      make DESTDIR="$out" install
    `,
  }),
);
