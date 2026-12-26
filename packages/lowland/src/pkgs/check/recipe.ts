// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// Static only, so everything installed is for building against. configure
// looks for fork() to see if tests can run in children, which the patch does
// with clone().
export default /* @__PURE__ */ lib.pkg(({ gawk = pkgs.gawk() }) => ({
  name: "check",
  version: pin.version,
  description: "Framework for tests of C programs",
  license: "LGPL-2.1-or-later",
  src: lib.source(pin, {
    patches: [host(new URL("./patches/clone-tests.patch", import.meta.url))],
  }),
  // checkmk is an awk script, which BusyBox's awk misreads.
  buildDeps: [gawk],
  runtimeDeps: [gawk],
  cache: lib.ccache(),
  build: `
    sed 's/^ac_cv_func_fork=no/ac_cv_func_fork=yes/' "$CONFIG_SITE" >config.site
    CONFIG_SITE=$PWD/config.site ./configure --prefix=/usr --disable-subunit --disable-build-docs
    make -j"$CORES" SUBDIRS="lib src checkmk"
    make SUBDIRS="lib src checkmk" DESTDIR="$out" install
  `,
}));
