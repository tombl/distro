// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(() => ({
  name: "pv",
  version: pin.version,
  description: "Show the progress of data through a pipe",
  license: "GPL-3.0-or-later",
  src: lib.source(pin, {
    patches: [host(new URL("./patches/posix-spawn.patch", import.meta.url))],
  }),
  cache: lib.ccache(),
  build: `
    ./configure --prefix=/usr --disable-nls
    make -j"$CORES"
    make DESTDIR="$out" install
  `,
}));
