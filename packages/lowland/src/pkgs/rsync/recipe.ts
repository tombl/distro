// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// The patches run the receiver, the daemon and its connections with clone().
export default /* @__PURE__ */ lib.pkg(
  ({ gawk = pkgs.gawk(), zlib = pkgs.zlib(), busybox = pkgs.busybox() }) => ({
    name: "rsync",
    version: pin.version,
    description: "Copy files between machines, sending only what changed",
    license: "GPL-3.0-or-later",
    src: lib.source(pin, {
      patches: [
        host(new URL("./patches/clone-transfer.patch", import.meta.url)),
        host(new URL("./patches/clone-daemon.patch", import.meta.url)),
      ],
    }),
    // BusyBox's awk drops the backslashes that quote the help text.
    buildDeps: [gawk, zlib],
    // The daemon's hooks run in /bin/sh.
    runtimeDeps: [busybox],
    cache: lib.ccache(),
    // There are no packages for the libraries turned off here. A peer that has
    // them agrees on zlib and MD5 instead.
    build: `
    ./configure --prefix=/usr --without-included-zlib --disable-md2man \
      --disable-openssl --disable-xxhash --disable-lz4 --disable-zstd \
      --disable-acl-support --disable-idn
    make -j"$CORES"
    make DESTDIR="$out" install
  `,
  }),
);
