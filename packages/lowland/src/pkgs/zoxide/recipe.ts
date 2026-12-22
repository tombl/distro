// SPDX-License-Identifier: MIT

import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(() => ({
  name: "zoxide",
  version: pin.version,
  description: "Jump to directories you use often",
  license: "MIT AND MPL-2.0 AND (Apache-2.0 OR CC0-1.0 OR MIT-0)",
  ...lib.cargo(lib.source(pin)),
}));
