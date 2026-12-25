// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

const patch = (name: string) => host(new URL(`./patches/${name}`, import.meta.url));

// GLib calls functions through pointers of other types, which WebAssembly
// refuses, and starts programs with fork(). The patches fix both, and -mgc lets
// them ask a function for its type. dlopen() links and always fails, so GModule
// is built without it, as on a system that has none.
//
// The commands are in the package itself. The libraries, and what builds
// programs with them, are in `dev`.
export default /* @__PURE__ */ lib.pkg(
  ({
    libffi = pkgs.libffi(),
    meson = pkgs.meson(),
    pcre2 = pkgs.pcre2(),
    python3 = pkgs.python3(),
    zlib = pkgs.zlib(),
  }) => ({
    name: "glib",
    version: pin.version,
    description: "Core library of GNOME, with its commands for files, settings and D-Bus",
    license: "LGPL-2.1-or-later",
    src: lib.source(pin, {
      patches: [
        patch("function-types.patch"),
        patch("spawn-clone.patch"),
        patch("mapped-file-read.patch"),
      ],
    }),
    buildDeps: [libffi, meson, pcre2.dev, zlib],
    // glib-mkenums, glib-genmarshal and gdbus-codegen are Python programs.
    outputs: { dev: { runtimeDeps: [libffi, pcre2.dev, python3, zlib] } },
    cache: lib.ccache(),
    env: { CFLAGS: "-O2 -mgc" },
    build: `
    sed -i 's/have_dlopen_dlsym = true/have_dlopen_dlsym = false/' meson.build
    meson setup build --prefix=/usr --libdir=lib --buildtype=plain \
      -Dtests=false -Dnls=disabled -Dselinux=disabled -Dlibmount=disabled \
      -Dman-pages=disabled -Dintrospection=disabled -Dsysprof=disabled
    ninja -C build
    DESTDIR="$out" meson install -C build --no-rebuild
    mkdir -p "$dev/usr/bin" "$dev/usr/share"
    mv "$out/usr/include" "$out/usr/lib" "$dev/usr/"
    mv "$out/usr/share/aclocal" "$out/usr/share/gettext" "$out/usr/share/glib-2.0" "$dev/usr/share/"
    for tool in gdbus-codegen glib-compile-resources glib-genmarshal glib-gettextize \
      glib-mkenums gobject-query gtester gtester-report; do
      mv "$out/usr/bin/$tool" "$dev/usr/bin/"
    done
  `,
  }),
);
