// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

/**
 * Interprets x86-64 Linux programs. CPU-bound work takes roughly 20 to 100
 * times as long as in our own builds. Run `blink program` or register Blink
 * as an interpreter with binfmt_misc to start programs by name.
 *
 * The last release is from January 2024 and lacks much of what current programs
 * need, so this is a later commit.
 */
export default /* @__PURE__ */ lib.pkg(() => ({
  name: "blink",
  version: pin.version,
  description: "Run x86-64 Linux programs",
  license: "ISC",
  src: lib.source(pin, { patches: [host(new URL("./patches/nommu.patch", import.meta.url))] }),
  cache: lib.ccache(),
  maxMemory: 1024 ** 3,
  // "Metal" boots disk images. The interpreter needs more than our usual stack.
  build: `
    export LDFLAGS="-Wl,-z,stack-size=1048576,--strip-all"
    ./configure --prefix=/usr --disable-jit --disable-metal --static
    # Use Clang's reproducible __TIMESTAMP__ instead of the Makefile's wall clock.
    make -j"$CORES" MODE=rel BUILD_TIMESTAMP= o/rel/blink/blink
    install -D -m 755 o/rel/blink/blink "$out/usr/bin/blink"
  `,
}));
