// SPDX-License-Identifier: MIT

import * as lib from "../lib/index.ts";
import modules from "./modules.json" with { type: "json" };
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(() => ({
  name: "hugo",
  version: pin.version,
  description: "Build web sites from Markdown and templates",
  license: "Apache-2.0 AND BSD-2-Clause AND BSD-3-Clause AND MIT AND MPL-2.0 AND Unlicense",
  ...lib.go(lib.source(pin), modules),
}));
