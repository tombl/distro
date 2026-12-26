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
    patches: [host(new URL("./patches/clone-processes.patch", import.meta.url))],
  }),
  cache: lib.ccache(),
  build: `
    # The patch changes these together. Their times shouldn't say otherwise, or
    # make runs the Autotools.
    touch aclocal.m4
    touch configure Makefile.in src/include/config.h.in
    # The kernel has no System V shared memory. pv -c works without it.
    ./configure --prefix=/usr --disable-ipc
    make -j"$CORES"
    make DESTDIR="$out" install
    rm -r "$out/usr/share/doc"
  `,
}));
