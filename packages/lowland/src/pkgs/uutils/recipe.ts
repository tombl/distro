// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// One program, `coreutils`, which takes the command's name as its first
// argument. The features are upstream's for musl, `feat_os_unix_musl`, without
// `who`, `users` and `pinky`: musl keeps no records of who is logged in.
export default /* @__PURE__ */ lib.pkg(() => ({
  name: "uutils",
  version: pin.version,
  description: "Common file, text and shell commands, written in Rust",
  license:
    "MIT AND Apache-2.0 AND BSD-2-Clause AND CC0-1.0 AND ISC AND Unicode-3.0 AND Unicode-DFS-2016 AND Zlib",
  ...lib.cargo(
    lib.source(pin, {
      patches: [
        host(new URL("./patches/tac-no-mmap.patch", import.meta.url)),
        host(new URL("./patches/uptime-loadavg.patch", import.meta.url)),
      ],
    }),
    { flags: ["--no-default-features", "--features", "feat_Tier1,feat_require_unix_musl"] },
  ),
}));
