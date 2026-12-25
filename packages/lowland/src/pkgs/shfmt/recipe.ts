// SPDX-License-Identifier: MIT

import * as lib from "../lib/index.ts";
import modules from "./modules.json" with { type: "json" };
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(() => ({
  name: "shfmt",
  version: pin.version,
  description: "Format shell scripts",
  license: "BSD-3-Clause AND Apache-2.0",
  ...lib.go(lib.source(pin), modules, { packages: ["./cmd/shfmt"] }),
}));
