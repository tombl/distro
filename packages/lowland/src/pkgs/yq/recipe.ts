// SPDX-License-Identifier: MIT

import * as lib from "../lib/index.ts";
import modules from "./modules.json" with { type: "json" };
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(() => ({
  name: "yq",
  version: pin.version,
  description: "Read and change YAML, JSON, TOML, XML and INI",
  license: "MIT AND Apache-2.0 AND BSD-2-Clause AND BSD-3-Clause AND MPL-2.0",
  ...lib.go(lib.source(pin), modules),
}));
