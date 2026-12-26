// SPDX-License-Identifier: MIT

import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

/**
 * Leaves out `ninja -t browse`, a web server that needs fork(), and has Ninja
 * build itself from a copy: without mmap(), the linker writes over the old
 * program rather than replacing it, which fails while it runs.
 */
export const adapt = `
    sed -i -e '/def supports_ninja_browse/a \\        return False' \\
      -e '/def can_rebuild_in_place/a \\        return False' configure.py
`;

export default /* @__PURE__ */ lib.pkg(
  ({ python3 = pkgs.python3(), busybox = pkgs.busybox() }) => ({
    name: "ninja",
    version: pin.version,
    description: "Small build system that starts quickly",
    license: "Apache-2.0",
    src: lib.source(pin),
    buildDeps: [python3],
    // Commands run in /bin/sh.
    runtimeDeps: [busybox],
    cache: lib.ccache(),
    build: `
    ${adapt}
    # configure.py always asks for debugging information.
    LDFLAGS=-Wl,--strip-debug python3 configure.py --bootstrap
    install -Dm755 ninja "$out/usr/bin/ninja"
  `,
  }),
);
