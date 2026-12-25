// SPDX-License-Identifier: MIT

import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(() => ({
  name: "fd",
  version: pin.version,
  description: "Find files by name",
  license: "MIT AND Unicode-DFS-2016",
  ...lib.cargo(lib.source(pin)),
}));
