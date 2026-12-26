// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// The patch starts commands with posix_spawn(). Without it, configure leaves out
// pipes and system().
export default /* @__PURE__ */ lib.pkg(({ busybox = pkgs.busybox() }) => ({
  name: "mawk",
  version: pin.version,
  description: "Small and fast awk, a language for processing text",
  license: "GPL-2.0-only",
  src: lib.source(pin, {
    patches: [host(new URL("./patches/posix-spawn.patch", import.meta.url))],
  }),
  // system() and pipes run /bin/sh.
  runtimeDeps: [busybox],
  cache: lib.ccache(),
  build: `
    ./configure --prefix=/usr
    make -j"$CORES"
    make DESTDIR="$out" install
  `,
}));
