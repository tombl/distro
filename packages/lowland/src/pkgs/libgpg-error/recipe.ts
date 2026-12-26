// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// Static only, so everything installed is for building against.
export default /* @__PURE__ */ lib.pkg(() => ({
  name: "libgpg-error",
  version: pin.version,
  description: "Error codes and helpers shared by GnuPG and its libraries",
  // gpg-error is GPL-2.0-or-later.
  license: "LGPL-2.1-or-later AND GPL-2.0-or-later",
  src: lib.source(pin, {
    patches: [host(new URL("./patches/clone-spawn.patch", import.meta.url))],
  }),
  cache: lib.ccache(),
  // The library's own configuration program replaced gpg-error-config, which
  // only its users of old look for.
  build: `
    ./configure --prefix=/usr --disable-doc --disable-tests
    make -j"$CORES"
    make DESTDIR="$out" install
  `,
}));
