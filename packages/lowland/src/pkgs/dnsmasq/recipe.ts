// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// It always stays in the foreground, see the patch. DNSSEC needs Nettle, which
// isn't packaged, and fork().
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
    make -j"$CORES" CC=cc CFLAGS=-O2
    install -Dm755 src/dnsmasq "$out/usr/bin/dnsmasq"
    mkdir -p "$out/var/lib/misc"
    install -Dm644 dnsmasq.conf.example "$out/etc/dnsmasq.conf"
  `,
}));
