// SPDX-License-Identifier: MIT

import * as lib from "../lib/index.ts";
import modules from "./modules.json" with { type: "json" };
import pin from "./source.json" with { type: "json" };

// Distributions also give it the date of the build, which --version shows.
export default /* @__PURE__ */ lib.pkg(() => ({
  name: "gh",
  version: pin.version,
  description: "Work with GitHub from the terminal",
  license: "MIT AND Apache-2.0 AND BSD-2-Clause AND BSD-3-Clause AND MPL-2.0 AND Unlicense",
  ...lib.go(lib.source(pin), modules, {
    packages: ["./cmd/gh"],
    variables: { "github.com/cli/cli/v2/internal/build.Version": pin.version },
  }),
}));
