// SPDX-License-Identifier: MIT

import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(() => ({
  name: "eza",
  version: pin.version,
  description: "List files with colors, icons and Git status",
  // The GPL with a linking exception is libgit2's, and the LGPL its xdiff's.
  license:
    "EUPL-1.2 AND BSD-3-Clause AND GPL-2.0-only WITH GCC-exception-2.0 AND LGPL-2.1-or-later AND MIT AND MPL-2.0 AND Zlib AND (Apache-2.0 OR BSL-1.0)",
  ...lib.cargo(lib.source(pin)),
}));
