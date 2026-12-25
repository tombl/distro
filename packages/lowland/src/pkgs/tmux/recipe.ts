// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// tmux forks for its server, and for the commands of panes, jobs and pipes.
const PATCHES = ["clone-server", "clone-panes", "clone-jobs", "clone-pipe-pane"].map((name) =>
  host(new URL(`./patches/${name}.patch`, import.meta.url)),
);

export default /* @__PURE__ */ lib.pkg(
  ({
    pkgconf = pkgs.pkgconf(),
    libevent = pkgs.libevent(),
    ncurses = pkgs.ncurses(),
    busybox = pkgs.busybox(),
  }) => ({
    name: "tmux",
    version: pin.version,
    description: "Run several terminals in one, and keep them running",
    license: "ISC AND BSD-2-Clause AND BSD-3-Clause",
    src: lib.source(pin, { patches: PATCHES }),
    buildDeps: [pkgconf, libevent.dev, ncurses.dev],
    // The shell, and the terminal database.
    runtimeDeps: [busybox, ncurses],
    cache: lib.ccache(),
    env: {
      // Nothing calls these, but without the answers tmux compiles its own,
      // which fork.
      ac_cv_func_daemon: "yes",
      ac_cv_have_decl_daemon: "yes",
      ac_cv_search_fdforkpty: "none required",
      ac_cv_search_forkpty: "none required",
      // The release has the parser that yacc would make.
      ac_cv_prog_found_yacc: "yes",
    },
    build: `
    ./configure --prefix=/usr
    make -j"$CORES"
    make DESTDIR="$out" install
  `,
  }),
);
