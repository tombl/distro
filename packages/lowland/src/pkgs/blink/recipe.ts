// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

/**
 * Runs x86-64 Linux programs, slowly: every instruction is interpreted. Nothing
 * of ours depends on it. To start such programs by name, mount binfmt_misc and
 * register their ELF header with `/usr/bin/blink`.
 *
 * The last release is from January 2024 and lacks much of what current programs
 * need, so this is a later commit.
 */
export default /* @__PURE__ */ lib.pkg(() => ({
  name: "blink",
  version: pin.version,
  description: "Run x86-64 Linux programs",
  license: "ISC",
  // The patch teaches configure to look for mmap() and clone(). Without mmap(),
  // the program's memory is on pages from malloc and it can't map anything
  // shared. Without fork(), its processes start with clone(), or with
  // posix_spawn() when it has threads.
  src: lib.source(pin, { patches: [host(new URL("./patches/nommu.patch", import.meta.url))] }),
  cache: lib.ccache(),
  maxMemory: 1024 ** 3,
  // "Metal" boots disk images. The interpreter needs more than our usual stack.
  build: `
    ./configure --prefix=/usr --disable-jit --disable-metal --static
    sed -i 's|^LDFLAGS.*|& -Wl,-z,stack-size=1048576|' config.mk
    make -j"$CORES" MODE=rel o/rel/blink/blink
    install -D -m 755 o/rel/blink/blink "$out/usr/bin/blink"
  `,
}));
