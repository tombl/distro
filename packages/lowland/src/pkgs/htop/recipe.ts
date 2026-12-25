// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(({ ncurses = pkgs.ncurses() }) => ({
  name: "htop",
  version: pin.version,
  description: "Interactive viewer of processes",
  license: "GPL-2.0-or-later",
  src: lib.source(pin, {
    patches: [host(new URL("./patches/posix-spawn.patch", import.meta.url))],
  }),
  buildDeps: [ncurses.dev],
  // The terminal database.
  runtimeDeps: [ncurses],
  cache: lib.ccache(),
  // Unless it's static, htop loads the libraries for sensors and systemd with
  // dlopen().
  build: `
    ./configure --prefix=/usr --sysconfdir=/etc --enable-static --disable-sensors
    make -j"$CORES"
    make DESTDIR="$out" install
  `,
}));
