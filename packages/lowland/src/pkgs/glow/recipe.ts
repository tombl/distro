// SPDX-License-Identifier: MIT

import * as lib from "../lib/index.ts";
import modules from "./modules.json" with { type: "json" };
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(() => ({
  name: "glow",
  version: pin.version,
  description: "Read Markdown in the terminal",
  license: "MIT AND Apache-2.0 AND BSD-3-Clause",
  ...lib.go(lib.source(pin), modules, { variables: { "main.Version": pin.version } }),
}));
