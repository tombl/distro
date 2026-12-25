// SPDX-License-Identifier: MIT

import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(() => ({
  name: "sd",
  version: pin.version,
  description: "Find and replace text in files",
  license: "MIT",
  ...lib.cargo(lib.source(pin), { path: "sd-cli" }),
}));
