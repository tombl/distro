// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// Valkey can save its data and copy it to a replica from threads or from a
// forked child, and the patch leaves only the threads. Nothing rewrites the
// append-only file, which needs a child, so with "appendonly yes" it only grows.
//
// Modules are shared libraries, so only the built-in Lua engine works. jemalloc
// takes its memory with mmap(), so this uses musl's malloc(), as Alpine does.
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
    // It links with link-time optimization, which takes 700 MiB.
    maxMemory: 2 * 1024 ** 3,
    build: `
    make -j"$CORES" -C src CC=cc CXX=c++ AR=ar RANLIB=ranlib MALLOC=libc \
      DEBUG= BUILD_TLS=yes \
      valkey-server valkey-cli valkey-benchmark
    for name in valkey-server valkey-cli valkey-benchmark; do
      install -Dm755 src/$name "$out/usr/bin/$name"
    done
    install -Dm644 valkey.conf "$out/etc/valkey/valkey.conf"
  `,
  }),
);
