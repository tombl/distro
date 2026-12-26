// SPDX-License-Identifier: MIT

import * as lib from "../lib/index.ts";
import modules from "./modules.json" with { type: "json" };
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(() => ({
  name: "fzf",
  version: pin.version,
  description: "Choose from a list by typing parts of a name",
  license: "MIT AND BSD-3-Clause",
  ...lib.go(lib.source(pin), modules, {
    variables: { "main.version": pin.version, "main.revision": "lowland" },
  }),
}));
