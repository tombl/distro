// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(({ busybox = pkgs.busybox() }) => ({
  name: "zstd",
  version: pin.version,
  description: "Fast compression with the Zstandard format",
  license: "BSD-3-Clause OR GPL-2.0-only",
  src: lib.source(pin, { patches: [host(new URL("./patches/mmap.patch", import.meta.url))] }),
  outputs: { dev: true },
  // zstdgrep and zstdless are shell scripts.
  runtimeDeps: [busybox],
  cache: lib.ccache(),
  // Beyond the platform's default maximum, for the highest levels. Above 64 MiB,
  // --ultra -22 also needs --single-thread, which takes 1.1 GiB: the input that
  // threads keep would take 2 GiB alone.
  maxMemory: 2 * 1024 ** 3,
  build: `
    make -C programs -j"$CORES" zstd
    make -C programs PREFIX=/usr DESTDIR="$out" install
    make -C lib DESTDIR="$dev" PREFIX=/usr install-static install-includes install-pc
  `,
}));
