// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// dnsmasq forks for each DNS request over TCP. The patch runs the child's part
// from a function that clone() starts, and always stays in the foreground.
//
// Scripts run from a helper process, which also forks. The kernel has no
// inotify, so dnsmasq rereads files when it gets SIGHUP.
export default /* @__PURE__ */ lib.pkg(() => ({
  name: "dnsmasq",
  version: pin.version,
  description: "DNS forwarder, DHCP and TFTP server",
  license: "GPL-2.0-only OR GPL-3.0-only",
  src: lib.source(pin, {
    patches: [host(new URL("./patches/clone-processes.patch", import.meta.url))],
  }),
  cache: lib.ccache(),
  build: `
    # It reads the version from a file with a sort that BusyBox doesn't do.
    printf '#!/bin/sh\\necho ${pin.version}\\n' > bld/get-version
    sed -i 's|"/var/run/|"/run/|' src/config.h
    make -j"$CORES" CC=cc CFLAGS=-O2 COPTS="-DNO_SCRIPT -DNO_INOTIFY"
    install -Dm755 src/dnsmasq "$out/usr/sbin/dnsmasq"
    mkdir -p "$out/var/lib/misc"
    install -Dm644 dnsmasq.conf.example "$out/etc/dnsmasq.conf"
  `,
}));
