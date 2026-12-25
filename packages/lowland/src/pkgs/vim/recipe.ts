// SPDX-License-Identifier: MIT

import { file } from "../../build/index.ts";
import { busybox } from "../busybox/recipe.ts";
import { patched, pkg, source } from "../lib/index.ts";
import { ncurses } from "../ncurses/recipe.ts";
import pin from "./source.json" with { type: "json" };

// Vim starts programs with fork() in three places. USE_SYSTEM makes commands
// such as :! and :r! use system() instead, and channels and cscope are left
// out. Channels take :terminal and job_start() with them.
export const vim = pkg(() => ({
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
  // The shell, and the terminal database.
  dependencies: [busybox, ncurses],
  replaces: ["busybox"],
  source: patched(source(pin), [file(new URL("./patches/wasm-sys-wait.patch", import.meta.url))]),
  buildDependencies: [ncurses],
  env: { CFLAGS: "-O2 -DUSE_SYSTEM" },
  // The whole of "install" would add links such as view, a name another
  // package has.
  build: `
    ./configure --prefix=/ --with-features=normal --with-tlib=ncurses --enable-fail-if-missing \\
      --disable-gui --without-x --disable-netbeans --disable-channel --disable-cscope \\
      --disable-gpm --disable-sysmouse --disable-canberra --disable-libsodium \\
      --disable-selinux --disable-nls
    make -j$(nproc) VIMRUNTIMEDIR=/usr/share/vim/vim91
    make -C src DESTDIR=/out STRIP=true installvimbin installtools installruntime
    mkdir -p /out/usr/share
    mv /out/share/vim /out/usr/share
  `,
}));
