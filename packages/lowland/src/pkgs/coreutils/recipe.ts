// SPDX-License-Identifier: MIT

import { file } from "../../build/index.ts";
import { patched, pkg, source } from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// stdbuf is left out: it loads a shared library into the program it runs. sort has no
// --compress-program, which needs fork().
export const coreutils = pkg(() => ({
  name: "coreutils",
  version: pin.version,
  description: "GNU's basic commands for files, text and the shell",
  // The Info manual is under the GFDL.
  license: "GPL-3.0-or-later AND GFDL-1.3-no-invariants-or-later",
  replaces: ["busybox"],
  source: patched(source(pin), [
    file(new URL("./patches/savewd-no-fork.patch", import.meta.url)),
    file(new URL("./patches/install-posix-spawn.patch", import.meta.url)),
    file(new URL("./patches/split-posix-spawn.patch", import.meta.url)),
    file(new URL("./patches/timeout-posix-spawn.patch", import.meta.url)),
  ]),
  // configure refuses to run as root without this.
  env: { FORCE_UNSAFE_CONFIGURE: "1" },
  // SUBDIRS leaves out gnulib's own tests, which need mmap().
  build: `
    ./configure --prefix=/ --disable-nls --disable-acl --disable-libcap --without-selinux \\
      --enable-install-program=arch,hostname --enable-no-install-program=stdbuf
    make -j$(nproc) SUBDIRS=.
    make DESTDIR=/out SUBDIRS=. install
  `,
}));
