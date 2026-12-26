// SPDX-License-Identifier: MIT

import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(({ less = pkgs.less() }) => ({
  name: "bat",
  version: pin.version,
  description: "Show files with syntax highlighting and Git changes",
  // The LGPL is ansi_colours'. `bat --acknowledgements` has the syntaxes' and themes'.
  license:
    "MIT AND Apache-2.0 AND BSD-2-Clause AND BSD-3-Clause AND LGPL-3.0-or-later AND Unicode-DFS-2016 AND Zlib",
  ...lib.cargo(lib.source(pin)),
  // BusyBox's breaks up lines with characters outside ASCII, such as the frame.
  runtimeDeps: [less],
}));
