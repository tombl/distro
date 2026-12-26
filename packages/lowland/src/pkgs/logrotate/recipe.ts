// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// The patches start commands with clone(), and read the configuration instead of
// mapping it. Nothing here runs it: that takes cron, or a line in a script.
export default /* @__PURE__ */ lib.pkg(({ popt = pkgs.popt(), busybox = pkgs.busybox() }) => ({
  name: "logrotate",
  version: pin.version,
  description: "Rotates, compresses, mails and removes log files",
  license: "GPL-2.0-or-later",
  src: lib.source(pin, {
    patches: [
      host(new URL("./patches/clone-commands.patch", import.meta.url)),
      host(new URL("./patches/read-config.patch", import.meta.url)),
    ],
  }),
  buildDeps: [popt],
  // Its scripts run in /bin/sh, and gzip compresses.
  runtimeDeps: [busybox],
  cache: lib.ccache(),
  build: `
    ./configure --prefix=/usr --sbindir=/usr/bin --without-acl --without-selinux
    make -j"$CORES"
    make DESTDIR="$out" install
  `,
}));
