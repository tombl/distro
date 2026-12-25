// SPDX-License-Identifier: MIT

import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(() => ({
  name: "starship",
  version: pin.version,
  description: "A prompt for any shell that shows what the directory holds",
  license:
    "ISC AND MIT AND Apache-2.0 AND BSD-3-Clause AND MPL-2.0 AND Unicode-3.0 AND Unlicense AND Zlib",
  ...lib.cargo(lib.source(pin)),
  // It reads a repository's packs whole.
  maxMemory: 1024 ** 3,
}));
