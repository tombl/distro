// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// The command only: nothing links libzstd yet. The scripts zstdgrep and zstdless
// are left out, as they need GNU grep and less.
export default /* @__PURE__ */ lib.pkg(() => ({
  name: "zstd",
  version: pin.version,
  apk: { revision: 1 },
  description: "Fast compression with the Zstandard format",
  license: "BSD-3-Clause OR GPL-2.0-only",
  src: lib.source(pin, { patches: [host(new URL("./patches/mmap.patch", import.meta.url))] }),
  cache: lib.ccache(),
  // Beyond the platform's default maximum, for the highest levels. Above 64 MiB,
  // --ultra -22 also needs --single-thread, which takes 1.1 GiB: the input that
  // threads keep would take 2 GiB alone.
  maxMemory: 2 * 1024 ** 3,
  build: `
    make -C programs -j"$CORES" zstd
    make -C programs PREFIX=/usr DESTDIR="$out" install
    for script in zstdgrep zstdless; do
      rm "$out/usr/bin/$script" "$out/usr/share/man/man1/$script.1"
    done
  `,
}));
