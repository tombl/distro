// SPDX-License-Identifier: MIT

import * as lib from "../lib/index.ts";
import modules from "./modules.json" with { type: "json" };
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(() => ({
  name: "caddy",
  version: pin.version,
  description: "Serve sites over HTTPS, with automatic certificates",
  license: "Apache-2.0 AND BSD-2-Clause AND BSD-3-Clause AND CC0-1.0 AND MIT",
  ...lib.go(lib.source(pin), modules, {
    packages: ["./cmd/caddy"],
    // As in upstream's releases: its ACME server keeps its data in bbolt.
    tags: ["nobadger", "nomysql", "nopgx"],
    variables: { "github.com/caddyserver/caddy/v2.CustomVersion": `v${pin.version}` },
  }),
}));
