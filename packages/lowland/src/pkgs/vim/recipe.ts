// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// Vim starts programs with fork() in three places. USE_SYSTEM makes commands
// such as :! and :r! use system() instead, and channels and cscope are left
// out. Channels take :terminal and job_start() with them.
export default /* @__PURE__ */ lib.pkg(
  ({ busybox = pkgs.busybox(), ncurses = pkgs.ncurses() }) => ({
    name: "vim",
    version: pin.version,
    description: "Text editor with modes, scripts and syntax highlighting",
    // Vim's own licence, xdiff's (LGPL) and xxd's (MIT or GPL). The rest are
    // named at the top of some of the files for file types, tarPlugin.vim,
    // and the netrw and editorconfig plugins.
    license: [
      "Vim",
      "LGPL-2.1-or-later",
      "(MIT OR GPL-2.0-only)",
      "0BSD",
      "Apache-2.0",
      "Apache-2.0 WITH Swift-exception",
      "BSD-2-Clause",
      "BSD-3-Clause",
      "GPL-1.0-or-later",
      "GPL-2.0-only",
      "GPL-3.0-or-later",
      "ISC",
      "MIT",
    ].join(" AND "),
    apk: { replaces: ["busybox"] },
    src: lib.source(pin, {
      patches: [host(new URL("./patches/wasm-sys-wait.patch", import.meta.url))],
    }),
    buildDeps: [ncurses.dev],
    // The shell, and the terminal database.
    runtimeDeps: [busybox, ncurses],
    env: { CFLAGS: "-O2 -DUSE_SYSTEM" },
    cache: lib.ccache(),
    // The whole of "install" would add links such as view, a name another
    // package has.
    build: `
    ./configure --prefix=/usr --with-features=normal --with-tlib=ncurses --enable-fail-if-missing \\
      --disable-gui --without-x --disable-netbeans --disable-channel --disable-cscope \\
      --disable-gpm --disable-sysmouse --disable-canberra --disable-libsodium \\
      --disable-selinux --disable-nls
    make -j"$CORES"
    make -C src DESTDIR="$out" STRIP=true installvimbin installtools installruntime
  `,
  }),
);
