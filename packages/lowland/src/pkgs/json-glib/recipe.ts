// SPDX-License-Identifier: MIT

import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

export default /* @__PURE__ */ lib.pkg(({ glib = pkgs.glib(), meson = pkgs.meson() }) => ({
  name: "json-glib",
  version: pin.version,
  description: "Library to read and write JSON with GLib, with commands to check and format it",
  license: "LGPL-2.1-or-later",
  src: lib.source(pin),
  buildDeps: [glib.dev, meson],
  outputs: { dev: { runtimeDeps: [glib.dev] } },
  cache: lib.ccache(),
  build: `
    meson setup build --prefix=/usr --libdir=lib --buildtype=plain \
      -Dintrospection=disabled -Ddocumentation=disabled -Dnls=disabled -Dtests=false
    ninja -C build
    DESTDIR="$out" meson install -C build --no-rebuild
    mkdir -p "$dev/usr"
    mv "$out/usr/include" "$out/usr/lib" "$dev/usr/"
  `,
}));
