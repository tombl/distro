// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// The patches start children with clone(). fusermount3 gets no set-user-ID bit,
// as programs run as root.
export default /* @__PURE__ */ lib.pkg(({ meson = pkgs.meson() }) => ({
  name: "fuse3",
  version: pin.version,
  description: "Library and commands for file systems that are programs",
  license: "GPL-2.0-only AND LGPL-2.1-only",
  src: lib.source(pin, {
    patches: [
      host(new URL("./patches/clone-child.patch", import.meta.url)),
      host(new URL("./patches/clone-daemon.patch", import.meta.url)),
      host(new URL("./patches/no-cuse.patch", import.meta.url)),
    ],
  }),
  buildDeps: [meson],
  outputs: { dev: true },
  cache: lib.ccache(),
  build: `
    meson setup build --prefix=/usr --libdir=lib --sbindir=bin --sysconfdir=/etc \
      --buildtype=plain -Dexamples=false -Dtests=false -Duseroot=false \
      -Dinitscriptdir= -Dudevrulesdir=/usr/lib/udev/rules.d -Denable-io-uring=false -Ddisable-libc-symbol-version=true
    ninja -C build
    DESTDIR="$out" meson install -C build --no-rebuild
    rm -r "$out/usr/lib/udev"
    mkdir -p "$dev/usr"
    mv "$out/usr/include" "$out/usr/lib" "$dev/usr/"
  `,
}));
