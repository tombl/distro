// SPDX-License-Identifier: MIT

import { file } from "../../build/index.ts";
import { patched, pkg, source } from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// Upstream builds quickjs-ng with CMake, but it has only a few files, and the release
// has the ones that are generated from JavaScript.
export const quickjs = pkg(() => ({
  name: "quickjs",
  version: pin.version,
  description: "Small JavaScript engine and shell",
  license: "MIT",
  source: patched(source(pin), [
    file(new URL("./patches/wasm-posix-spawn.patch", import.meta.url)),
    file(new URL("./patches/worker-pthread-trampoline.patch", import.meta.url)),
  ]),
  // Parsed JSON takes several times the size of the file.
  maxMemory: 1024 ** 3,
  build: `
    engine="dtoa libregexp libunicode quickjs quickjs-libc"
    for file in $engine gen/repl gen/standalone qjs qjsc; do
      cc -D_GNU_SOURCE -O2 -I. -c "$file.c" -o "$file.o"
    done
    engine=$(printf '%s.o ' $engine)
    mkdir -p /out/bin /out/include
    cc -o /out/bin/qjs $engine gen/repl.o gen/standalone.o qjs.o
    cc -o /out/bin/qjsc $engine qjsc.o
    cp quickjs.h quickjs-libc.h /out/include
  `,
}));
