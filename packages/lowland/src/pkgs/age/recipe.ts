// SPDX-License-Identifier: MIT

import * as lib from "../lib/index.ts";
import modules from "./modules.json" with { type: "json" };
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(() => ({
  name: "age",
  version: pin.version,
  description: "Encrypt files to keys or passphrases",
  license: "BSD-3-Clause",
  ...lib.go(lib.source(pin), modules, {
    packages: ["./cmd/age", "./cmd/age-keygen"],
    variables: { "main.Version": `v${pin.version}` },
  }),
}));
