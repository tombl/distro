// SPDX-License-Identifier: MIT

import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(() => ({
  name: "uv",
  version: pin.version,
  description: "Install Python packages and manage Python projects",
  license: "MIT",
  ...lib.cargo(lib.source(pin), { path: "crates/uv" }),
}));
