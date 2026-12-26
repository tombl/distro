// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// The patch takes TLS from ring, since AWS-LC has no port. It also reads files
// instead of mapping them, and knows that this platform has musl, which uv
// finds by the program's loader elsewhere.
export default /* @__PURE__ */ lib.pkg(() => ({
  name: "uv",
  version: pin.version,
  description: "Install Python packages and manage Python projects",
  license:
    "MIT AND Apache-2.0 AND BSD-3-Clause AND CC0-1.0 AND CDLA-Permissive-2.0 AND ISC AND MPL-2.0 AND Unicode-3.0 AND Zlib AND Apache-2.0 WITH LLVM-exception",
  ...lib.cargo(
    lib.source(pin, { patches: [host(new URL("./patches/wasm-linux.patch", import.meta.url))] }),
    { path: "crates/uv" },
  ),
  maxMemory: 1024 ** 3,
}));
