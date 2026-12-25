// SPDX-License-Identifier: MIT

import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// Only the core: event loops, buffers and buffered connections. The rest is
// for HTTP, DNS, RPC, threads and OpenSSL, which nothing here uses yet.
export default /* @__PURE__ */ lib.pkg(() => ({
  name: "libevent",
  version: pin.version,
  description: "Library for waiting on files, signals and timers",
  license: "BSD-3-Clause AND ISC",
  src: lib.source(pin),
  outputs: { dev: true },
  cache: lib.ccache(),
  build: `
    ./configure --prefix=/usr --disable-shared --disable-openssl --disable-thread-support \\
      --disable-samples --disable-libevent-regress
    set -- lib_LTLIBRARIES=libevent_core.la pkgconfig_DATA=libevent_core.pc dist_bin_SCRIPTS=
    make -j"$CORES" "$@"
    make DESTDIR="$dev" "$@" install
    rm "$dev"/usr/lib/*.la
  `,
}));
