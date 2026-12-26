// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// The kernel can't map files into memory. The patch has just read a file to
// hash it, and leaves out the blake3 crate's feature for mapping one.
export default /* @__PURE__ */ lib.pkg(() => ({
  name: "just",
  version: pin.version,
  description: "Run a project's commands from a justfile",
  license: "CC0-1.0 AND Apache-2.0 AND MIT AND MPL-2.0",
  ...lib.cargo(
    lib.source(pin, { patches: [host(new URL("./patches/no-mmap.patch", import.meta.url))] }),
  ),
}));
