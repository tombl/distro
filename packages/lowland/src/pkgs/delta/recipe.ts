// SPDX-License-Identifier: MIT

import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(() => ({
  name: "delta",
  version: pin.version,
  description: "Show diffs with syntax highlighting",
  // The GPL with a linking exception is libgit2's, and the LGPL that of its xdiff
  // and of ansi_colours. The syntaxes and themes come from bat.
  license:
    "MIT AND Apache-2.0 AND BSD-2-Clause AND BSD-3-Clause AND CC0-1.0 AND GPL-2.0-only WITH GCC-exception-2.0 AND ISC AND LGPL-2.1-or-later AND LGPL-3.0-or-later AND MPL-2.0 AND Unicode-3.0 AND Unicode-DFS-2016 AND Zlib AND blessing",
  ...lib.cargo(lib.source(pin)),
}));
