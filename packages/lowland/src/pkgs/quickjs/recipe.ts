// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// quickjs-ng. Upstream builds with CMake, but there are only a few files, and
// the ones generated from JavaScript come with the source.
export default /* @__PURE__ */ lib.pkg(() => ({
  name: "quickjs",
  version: pin.version,
  apk: { revision: 1 },
  description: "Small JavaScript engine and shell",
  license: "MIT",
  src: lib.source(pin, {
    patches: [
      host(new URL("./patches/wasm-posix-spawn.patch", import.meta.url)),
      host(new URL("./patches/worker-pthread-trampoline.patch", import.meta.url)),
    ],
  }),
  outputs: { dev: true },
  cache: lib.ccache(),
  // Parsed JSON takes several times the size of the file.
  maxMemory: 1024 ** 3,
  build: `
    engine="dtoa libregexp libunicode quickjs quickjs-libc"
    for file in $engine gen/repl gen/standalone qjs qjsc; do
      cc -D_GNU_SOURCE -funsigned-char -O2 -I. -c "$file.c" -o "$file.o"
    done
    engine=$(printf '%s.o ' $engine)
    mkdir -p "$out/usr/bin"
    cc -o "$out/usr/bin/qjs" $engine gen/repl.o gen/standalone.o qjs.o
    cc -o "$out/usr/bin/qjsc" $engine qjsc.o
    install -Dm644 quickjs.h "$dev/usr/include/quickjs.h"
    install -Dm644 quickjs-libc.h "$dev/usr/include/quickjs-libc.h"
  `,
}));
