// SPDX-License-Identifier: MIT

import { file } from "../../build/index.ts";
import { busybox } from "../busybox/recipe.ts";
import { patched, pkg, source } from "../lib/index.ts";
import { openssl } from "../openssl/recipe.ts";
import pin from "./source.json" with { type: "json" };

// The patch starts the children of EXEC, SYSTEM and SHELL addresses with
// clone(). The "fork" option can't work that way, and reports an error.
export const socat = pkg(() => ({
  name: "socat",
  version: pin.version,
  description: "Relay data between files, sockets and programs",
  // The README says version 2 without "or later". Its permission to link OpenSSL
  // covers that library's old licence, not the Apache one of version 3.
  license: "GPL-2.0-only",
  // SYSTEM and SHELL addresses run /bin/sh.
  dependencies: [busybox],
  source: patched(source(pin), [
    file(new URL("./patches/wasm-clone-processes.patch", import.meta.url)),
  ]),
  buildDependencies: [openssl],
  // Readline is under the GPL's version 3 and socat is under version 2 alone.
  // The three wrappers need bash, and the "fork" option.
  build: `
    ./configure --prefix=/ --enable-openssl --disable-readline --disable-libwrap
    make -j$(nproc) progs
    make DESTDIR=/out install
    rm /out/bin/socat-*.sh
  `,
}));
