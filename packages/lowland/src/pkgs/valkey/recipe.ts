// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// Valkey can save its data and copy it to a replica from threads or from a
// forked child. It has threads, so clone() can't copy it, and the patch leaves
// only the threads. What still needs a child fails with an error: rewriting
// the append-only file and running as a daemon.
//
// Modules are shared libraries, so only the built-in Lua engine works.
export default /* @__PURE__ */ lib.pkg(
  ({ openssl = pkgs.openssl(), pkgconf = pkgs.pkgconf() }) => ({
    name: "valkey",
    version: pin.version,
    description: "In-memory data store that speaks the Redis protocol",
    license: "BSD-3-Clause",
    src: lib.source(pin, {
      patches: [host(new URL("./patches/no-fork.patch", import.meta.url))],
    }),
    buildDeps: [openssl.dev, pkgconf],
    cache: lib.ccache(),
    maxMemory: 1024 ** 3,
    build: `
    make -j"$CORES" -C src CC=cc CXX=c++ AR=ar RANLIB=ranlib MALLOC=libc \
      OPTIMIZATION=-O2 DEBUG= BUILD_TLS=yes USE_LIBBACKTRACE=no \
      valkey-server valkey-cli valkey-benchmark
    for name in valkey-server valkey-cli valkey-benchmark; do
      install -Dm755 src/$name "$out/usr/bin/$name"
    done
    install -Dm644 valkey.conf "$out/etc/valkey/valkey.conf"
  `,
  }),
);
