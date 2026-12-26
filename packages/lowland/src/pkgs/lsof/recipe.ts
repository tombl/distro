// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// The patch starts the helper that looks at files with clone().
export default /* @__PURE__ */ lib.pkg(() => ({
  name: "lsof",
  version: pin.version,
  description: "List open files, and the processes that have them open",
  license: "lsof",
  apk: { replaces: ["busybox"] },
  src: lib.source(pin, {
    patches: [host(new URL("./patches/clone-helper.patch", import.meta.url))],
  }),
  cache: lib.ccache(),
  // It would record who built it, where and when.
  env: { LSOF_CC: "cc", LSOF_HOST: "none", LSOF_LOGNAME: "none", LSOF_SYSINFO: "none" },
  build: `
    # Its scripts ask for Bash, but only use what any shell has.
    sed -i '1s|/bin/bash|/bin/sh|' lib/dialects/linux/Mksrc
    ./Configure -n linux
    make -j"$CORES"
    install -Dm755 lsof "$out/usr/bin/lsof"
    install -Dm644 Lsof.8 "$out/usr/share/man/man8/lsof.8"
  `,
}));
