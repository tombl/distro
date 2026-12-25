// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import { pkg } from "../lib/pkg.ts";
import { ccache } from "../lib/ccache.ts";
import { source } from "../lib/source.ts";
import pin from "./source.json" with { type: "json" };

// Only mke2fs, which makes ext2, ext3 and ext4 filesystems. BusyBox's makes
// ext2 only, and this takes its place. The interactive programs need fork() for
// their pager.
export default /* @__PURE__ */ pkg(() => ({
  name: "e2fsprogs",
  version: pin.version,
  description: "Make ext4 filesystems",
  // What mke2fs links: its own code and libsupport, libext2fs and libe2p,
  // libblkid, libuuid, libcom_err, and libsupport's dict.c. libblkid's files
  // name no version of the LGPL, which permits any.
  license:
    "GPL-2.0-only AND LGPL-2.0-only AND LGPL-2.1-or-later AND BSD-3-Clause AND MIT AND Kazlib",
  src: source(pin, {
    patches: [host(new URL("./patches/blkid-lseek.patch", import.meta.url))],
  }),
  apk: { replaces: ["busybox"] },
  cache: ccache(),
  build: `
    ./configure --prefix=/usr --disable-backtrace --disable-debugfs \
      --disable-defrag --disable-e2initrd-helper --disable-fsck \
      --disable-fuse2fs --disable-imager --disable-mmp --disable-nls \
      --disable-resizer --disable-rpath --disable-tdb --disable-tls \
      --disable-uuidd --without-libarchive --without-pthread \
      --with-crond-dir=no --with-systemd-unit-dir=no --with-udev-rules-dir=no
    make top-deps
    for directory in lib/et lib/uuid lib/blkid lib/support lib/ext2fs lib/e2p; do
      make -j"$CORES" -C "$directory"
    done
    make -j"$CORES" -C misc mke2fs
    install -Dm755 misc/mke2fs "$out/usr/bin/mke2fs"
    install -Dm644 misc/mke2fs.conf "$out/etc/mke2fs.conf"
  `,
}));
