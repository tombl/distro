// SPDX-License-Identifier: MIT

import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(() => ({
  name: "libev",
  version: pin.version,
  description: "Event loop for sockets, timers, signals and child processes",
  license: "BSD-2-Clause OR GPL-2.0-or-later",
  src: lib.source(pin),
  cache: lib.ccache(),
  // The kernel has no io_uring, and its rings would need shared mappings. The
  // loop uses epoll.
  env: { CPPFLAGS: "-DEV_USE_IOURING=0" },
  // event.h is for programs that use libevent, and would replace libevent's own.
  build: `
    ./configure --prefix=/usr
    make -j"$CORES"
    make DESTDIR="$out" install
    rm "$out/usr/include/event.h"
  `,
}));
