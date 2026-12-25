// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

const PATCHES = ["tac-no-mmap", "timespec-padding"].map((name) =>
  host(new URL(`./patches/${name}.patch`, import.meta.url)),
);

// One program, `coreutils`, which takes the command's name as its first
// argument.
export default /* @__PURE__ */ lib.pkg(() => ({
  name: "uutils",
  version: pin.version,
  description: "Common file, text and shell commands, written in Rust",
  license:
    "MIT AND Apache-2.0 AND BSD-2-Clause AND CC0-1.0 AND ISC AND Unicode-3.0 AND Unicode-DFS-2016 AND Zlib",
  ...lib.cargo(lib.source(pin, { patches: PATCHES })),
}));
