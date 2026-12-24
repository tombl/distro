// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// The kernel can't map files into memory. The patch reads them instead, and
// makes --mmap an error.
export default /* @__PURE__ */ lib.pkg(() => ({
  name: "ripgrep",
  version: pin.version,
  description: "Search the files in a directory for a pattern",
  license: "MIT AND BSD-3-Clause AND Unicode-DFS-2016",
  ...lib.cargo(
    lib.source(pin, { patches: [host(new URL("./patches/no-mmap.patch", import.meta.url))] }),
  ),
}));
