// SPDX-License-Identifier: MIT

import { pkg } from "../lib/pkg.ts";
import { links } from "./links.ts";

// The shells depend on this, so apk makes the links before it installs
// anything that could make a directory in their place.
export default /* @__PURE__ */ pkg(() => ({
  name: "filesystem",
  version: "1",
  description: "The links /bin, /sbin and /lib, which lead into /usr",
  license: "MIT",
  output: links,
}));
