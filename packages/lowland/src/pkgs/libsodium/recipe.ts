// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(() => ({
  name: "libsodium",
  version: pin.version,
  description: "Cryptographic library for encryption, signatures and hashing",
  license: "ISC",
  src: lib.source(pin, {
    patches: [host(new URL("./patches/no-page-protection.patch", import.meta.url))],
  }),
  cache: lib.ccache(),
  // NOMMU cannot protect guard pages. Use the aligned allocator without them.
  env: { ac_cv_func_mmap: "no", ac_cv_func_mlock: "no", ac_cv_func_mprotect: "no" },
  build: `
    ./configure --prefix=/usr --disable-pie
    make -j"$CORES"
    make DESTDIR="$out" install
  `,
}));
