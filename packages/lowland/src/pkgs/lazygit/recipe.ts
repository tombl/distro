// SPDX-License-Identifier: MIT

import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import modules from "./modules.json" with { type: "json" };
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(({ git = pkgs.git() }) => ({
  name: "lazygit",
  version: pin.version,
  description: "Work with Git in a terminal interface",
  license: "MIT AND Apache-2.0 AND BSD-2-Clause AND BSD-3-Clause AND Unlicense",
  runtimeDeps: [git],
  ...lib.go(lib.source(pin), modules, { variables: { "main.version": pin.version } }),
}));
