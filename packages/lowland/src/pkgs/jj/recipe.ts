// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// The patch drops mimalloc, which needs mmap(). jj only uses it on x86-64 and
// ARM, but compiles it everywhere.
export default /* @__PURE__ */ lib.pkg(({ less = pkgs.less() }) => ({
  name: "jj",
  version: pin.version,
  description: "Track the versions of files, in Git repositories",
  license:
    "Apache-2.0 AND BSD-3-Clause AND MIT AND MPL-2.0 AND Unicode-3.0 AND Unicode-DFS-2016 AND WTFPL AND Zlib",
  ...lib.cargo(
    lib.source(pin, { patches: [host(new URL("./patches/no-mimalloc.patch", import.meta.url))] }),
    { path: "cli" },
  ),
  // BusyBox's lacks the options it passes. The built-in pager needs the terminal
  // database that comes with this one.
  runtimeDeps: [less],
  // It reads a repository's packs whole.
  maxMemory: 1024 ** 3,
}));
