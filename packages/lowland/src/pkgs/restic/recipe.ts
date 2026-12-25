// SPDX-License-Identifier: MIT

import * as lib from "../lib/index.ts";
import modules from "./modules.json" with { type: "json" };
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(() => ({
  name: "restic",
  version: pin.version,
  description: "Back up files, encrypted and without duplicates",
  license: "BSD-2-Clause AND Apache-2.0 AND BSD-3-Clause AND ISC AND MIT AND MPL-2.0",
  ...lib.go(lib.source(pin), modules, { packages: ["./cmd/restic"] }),
}));
