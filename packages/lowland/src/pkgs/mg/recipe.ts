// SPDX-License-Identifier: MIT

import { fetch, host, tree } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(({ ncurses = pkgs.ncurses() }) => ({
  name: "mg",
  version: pin.version,
  description: "Small text editor with the keys of Emacs",
  // mg is in the public domain, which has no SPDX identifier. The functions it
  // brings along for systems that lack them aren't.
  license: "LicenseRef-Public-Domain AND BSD-2-Clause AND BSD-3-Clause AND BSD-4-Clause AND ISC",
  src: tree({
    "/": lib.source(pin, {
      patches: [host(new URL("./patches/posix-spawn.patch", import.meta.url))],
    }),
    // OpenBSD's list macros, from the copy tmux carries: musl has no such header.
    "/bsd/sys/queue.h": fetch(pin.queue.url, pin.queue.integrity),
  }),
  buildDeps: [ncurses.dev],
  // The terminal database.
  runtimeDeps: [ncurses],
  build: `
    ./configure --cflags="-O2 -Ibsd"
    make -j"$CORES"
    install -Dm755 mg "$out/usr/bin/mg"
    install -Dm644 mg.1 "$out/usr/share/man/man1/mg.1"
  `,
}));
