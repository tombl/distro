// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export const patches = [
  host(new URL("./patches/clone-launch.patch", import.meta.url)),
  host(new URL("./patches/clone-capsh.patch", import.meta.url)),
];

// No libpsx, which changes the capabilities of all threads by wrapping
// pthread_create() and the signal functions.
export const FLAGS = `CC=cc lib=lib prefix=/usr sbin=bin SHARED=no PTHREADS=no PAM_CAP=no LIBCSTATIC=yes \
GOLANG=no CAPSH_SHELL='-DSHELL=\\"/bin/sh\\"'`;

export default /* @__PURE__ */ lib.pkg(({ busybox = pkgs.busybox() }) => ({
  name: "libcap",
  version: pin.version,
  description: "Library and commands for the capabilities that make up root's power",
  license: "BSD-3-Clause OR GPL-2.0-only",
  src: lib.source(pin, { patches }),
  // capsh runs /bin/sh.
  runtimeDeps: [busybox],
  outputs: { dev: true },
  cache: lib.ccache(),
  // The Makefile would check a file by making it again, with a Bash script.
  build: `
    cp progs/capshdoc.c progs/capshdoc.c.cf
    make -j"$CORES" ${FLAGS}
    make ${FLAGS} DESTDIR="$out" install
    mkdir -p "$dev/usr/share/man"
    mv "$out/usr/include" "$out/usr/lib" "$dev/usr/"
    mv "$out/usr/share/man/man3" "$dev/usr/share/man/"
  `,
}));
