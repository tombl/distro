// SPDX-License-Identifier: MIT

import { select, tree } from "../../build/value.ts";
import { pkg } from "../lib/pkg.ts";
import { seed } from "../lib/seed.ts";

// The seed supplies the pinned Mozilla bundle until we build it directly.
export default /* @__PURE__ */ pkg(
  ({ bundle = select(seed, "/etc/ssl/cert.pem"), version = "3.131.1" }) => ({
    name: "ca-certificates",
    version,
    license: "MPL-2.0",
    apk: { description: "Mozilla CA certificate bundle" },
    output: tree({ "/etc/ssl/cert.pem": bundle }),
  }),
);
