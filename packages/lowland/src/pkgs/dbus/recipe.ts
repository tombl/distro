// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// The patches start programs with clone(). There is no dbus-launch: use
// dbus-run-session. The system bus runs as root, as there is no other user.
export default /* @__PURE__ */ lib.pkg(({ expat = pkgs.expat(), meson = pkgs.meson() }) => ({
  name: "dbus",
  version: pin.version,
  description: "Message bus that programs use to talk to each other",
  license: "AFL-2.1 OR GPL-2.0-or-later",
  src: lib.source(pin, {
    patches: [
      host(new URL("./patches/clone-spawn.patch", import.meta.url)),
      host(new URL("./patches/clone-daemon.patch", import.meta.url)),
      host(new URL("./patches/clone-run-session.patch", import.meta.url)),
      host(new URL("./patches/no-dbus-launch.patch", import.meta.url)),
    ],
  }),
  buildDeps: [expat.dev, meson],
  outputs: { dev: true },
  cache: lib.ccache(),
  build: `
    # The tests are always built, and one calls fork().
    sed -i "/^subdir('test')/d" meson.build
    meson setup build --prefix=/usr --libdir=lib --sysconfdir=/etc --localstatedir=/var \
      --buildtype=plain --wrap-mode=nodownload \
      -Druntime_dir=/run -Ddbus_user=root -Dsession_socket_dir=/tmp \
      -Dsystem_pid_file=/run/dbus/dbus.pid \
      -Dx11_autolaunch=disabled -Dapparmor=disabled -Dselinux=disabled -Dlibaudit=disabled \
      -Dsystemd=disabled -Dmodular_tests=disabled -Ddoxygen_docs=disabled \
      -Dducktype_docs=disabled -Dqt_help=disabled -Dxml_docs=disabled
    ninja -C build
    DESTDIR="$out" meson install -C build --no-rebuild
    mkdir -p "$dev/usr/lib"
    mv "$out/usr/include" "$dev/usr/"
    mv "$out"/usr/lib/* "$dev/usr/lib/"
    rmdir "$out/usr/lib"
  `,
}));
