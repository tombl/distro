// SPDX-License-Identifier: MIT

import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(() => ({
  name: "dust",
  version: pin.version,
  description: "Show which directories use the most space",
  license: "Apache-2.0 AND BSD-2-Clause AND MIT AND Unicode-DFS-2016",
  ...lib.cargo(lib.source(pin)),
}));
