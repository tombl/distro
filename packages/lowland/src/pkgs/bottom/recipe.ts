// SPDX-License-Identifier: MIT

import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(() => ({
  name: "bottom",
  version: pin.version,
  description: "Watch processes and system usage in graphs",
  license: "MIT AND ISC AND MPL-2.0 AND Unicode-DFS-2016 AND Zlib AND (Apache-2.0 OR BSL-1.0)",
  ...lib.cargo(lib.source(pin)),
}));
