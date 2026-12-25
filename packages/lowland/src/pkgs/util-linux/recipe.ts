// SPDX-License-Identifier: MIT

import { host } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import * as lib from "../lib/index.ts";
import pin from "./source.json" with { type: "json" };

// The patches make children with clone() where they need more than
// posix_spawn() can do before they start a program, and replace mmap().
const PATCHES = [
  "sulogin-callback-clone",
  "readprofile-posix-spawn",
  "namespace-child-management",
  "fsck-callback-clone",
  "switch-root-callback-clone",
  "wall-callback-clone",
  "fileutils-callback-clone",
  "setsid-callback-clone",
  "flock-posix-spawn",
  "pager-callback-clone",
  "script-callback-clone",
  "pty-session-drain",
  "more-callback-clone",
  "look-no-mmap",
  "dmesg-no-mmap",
  "fincore-cachestat",
  "libblkid-no-mmap",
  "cramfs-no-mmap",
  "libblkid-no-fork",
  "libmount-callback-clone",
  "uuidd-callback-clone",
  "test-fd-events",
  "lsfd-no-shared-memory",
].map((name) => host(new URL(`./patches/${name}.patch`, import.meta.url)));

// Everything upstream builds by default, except programs for what this kernel
// lacks: swapping, System V IPC, core scheduling, uclamp, zram, rfkill,
// watchdogs, real-time clocks, line disciplines, and memory and CPU hotplug.
export default /* @__PURE__ */ lib.pkg(
  ({
    pkgconf = pkgs.pkgconf(),
    ncurses = pkgs.ncurses(),
    readline = pkgs.readline(),
    sqlite3 = pkgs.sqlite3(),
    file = pkgs.file(),
    zlib = pkgs.zlib(),
    busybox = pkgs.busybox(),
  }) => ({
    name: "util-linux",
    version: pin.version,
    description: "Mount, partition and inspect disks, and other system commands",
    // README.licensing lists more: ISC and GPL-3.0-or-later are only in rfkill
    // and hwclock, and EUPL-1.2 only in coresched, which aren't installed.
    license:
      "GPL-2.0-or-later AND GPL-2.0-only AND GPL-1.0-or-later AND LGPL-2.1-or-later AND " +
      "BSD-2-Clause AND BSD-3-Clause AND BSD-4-Clause-UC AND MIT",
    src: lib.source(pin, { patches: PATCHES }),
    buildDeps: [pkgconf, ncurses.dev, readline, sqlite3.dev, file.dev, zlib],
    // more asks libmagic, which reads file's database.
    runtimeDeps: [busybox, file, ncurses],
    apk: { replaces: ["busybox", "coreutils"] },
    // Upstream's programs for testing code that others only reach as init, on
    // a stuck terminal or as another user.
    outputs: { dev: true, tests: true },
    cache: lib.ccache(),
    // Two scripts that list error and system call names are for bash, but need
    // little of it. configure has no flag for the six programs that the second
    // command leaves out.
    build: `
    sed -i -e '1s/bash/sh/' -e '/^trap /d' \
      -e 's/^"$@" \\(.*\\) <<< \\("[^"]*"\\)/echo \\2 | "$@" \\1/' \
      tools/all_errnos tools/all_syscalls
    sed -i -E 's/@BUILD_(CHCPU|CORESCHED|LDATTACH|LSIPC|RTCWAKE|UCLAMPSET)_TRUE@/#/' Makefile.in
    ./configure --prefix=/usr --bindir=/usr/bin --sbindir=/usr/bin --libdir=/usr/lib \
      --disable-shared --enable-static --disable-nls --enable-liblastlog2 \
      --disable-makeinstall-chown --disable-makeinstall-setuid \
      --without-systemd --without-python --without-udev --without-ncurses \
      --with-libz --without-cap-ng --without-selinux --without-audit \
      --without-btrfs --without-econf --without-user \
      --disable-swapon --disable-eject --disable-zramctl --disable-rfkill \
      --disable-wdctl --disable-hwclock --disable-chmem \
      --disable-ipcmk --disable-ipcrm --disable-ipcs
    make -j"$CORES"
    make DESTDIR="$out" usrsbin_execdir=/usr/bin install
    mkdir -p "$dev/usr/lib"
    mv "$out/usr/include" "$dev/usr/"
    mv "$out"/usr/lib/*.a "$out/usr/lib/pkgconfig" "$dev/usr/lib/"

    make -j"$CORES" test_fileutils test_pager test_mount_context_mount
    tests="$tests/usr/libexec/util-linux-tests"
    mkdir -p "$tests"
    cp test_fileutils test_pager test_mount_context_mount "$tests"
    cc -O2 -o "$tests/test_fd_events" misc-utils/test_fd_events.c
    compile() {
      cc -O2 -include config.h -I. -Iinclude -DTEST_PROGRAM_"$1" -o "$tests/$2" $3 .libs/libcommon.a
    }
    compile SWITCH_ROOT test_switch_root sys-utils/switch_root.c
    compile TTYMSG test_ttymsg term-utils/ttymsg.c
    compile SULOGIN test_sulogin "login-utils/sulogin.c login-utils/sulogin-consoles.c"
  `,
  }),
);
