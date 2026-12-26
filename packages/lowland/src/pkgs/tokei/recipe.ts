// SPDX-License-Identifier: MIT

import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(() => ({
  name: "tokei",
  version: pin.version,
  description: "Count lines of code by language",
  license: "MIT AND BSD-3-Clause AND MPL-2.0 AND (Apache-2.0 OR BSL-1.0)",
  ...lib.cargo(lib.source(pin)),
}));
