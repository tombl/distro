// SPDX-License-Identifier: MIT

import { file as host_file, select } from "../../build/index.ts";
import { busybox } from "../busybox/recipe.ts";
import { file } from "../file/recipe.ts";
import { compile, patched, pkg, source } from "../lib/index.ts";
import { ncurses } from "../ncurses/recipe.ts";
import { pkgconf } from "../pkgconf/recipe.ts";
import { readline } from "../readline/recipe.ts";
import { sqlite3 } from "../sqlite3/recipe.ts";
import { zlib } from "../zlib/recipe.ts";
import pin from "./source.json" with { type: "json" };

// They make children with clone() where they need more than posix_spawn() can
// do before they start a program, and replace mmap().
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
];

function built() {
  return compile({
    name: "util-linux",
    version: pin.version,
    source: patched(
      source(pin),
      PATCHES.map((name) => host_file(new URL(`./patches/${name}.patch`, import.meta.url))),
    ),
    buildDependencies: [file, ncurses, pkgconf, readline, sqlite3, zlib],
    // Two scripts that list error and system call names are for Bash, but need
    // little of it. configure has no flag for the six programs that the second
    // command leaves out.
    build: `
      sed -i -e '1s/bash/sh/' -e '/^trap /d' \\
        -e 's/^"$@" \\(.*\\) <<< \\("[^"]*"\\)/echo \\2 | "$@" \\1/' \\
        tools/all_errnos tools/all_syscalls
      sed -i -E 's/@BUILD_(CHCPU|CORESCHED|LDATTACH|LSIPC|RTCWAKE|UCLAMPSET)_TRUE@/#/' Makefile.in
      ./configure --prefix=/ --disable-shared --enable-static --disable-nls \\
        --disable-makeinstall-chown --disable-makeinstall-setuid \\
        --without-systemd --without-python --without-udev --without-ncurses \\
        --with-libz --without-cap-ng --without-selinux --without-audit \\
        --without-btrfs --without-econf --without-user \\
        --disable-swapon --disable-eject --disable-zramctl --disable-rfkill \\
        --disable-wdctl --disable-hwclock --disable-chmem \\
        --disable-ipcmk --disable-ipcrm --disable-ipcs
      make -j$(nproc)
      make DESTDIR=/out/package install

      make -j$(nproc) test_fileutils test_pager test_mount_context_mount
      mkdir /out/tests
      cp test_fileutils test_pager test_mount_context_mount /out/tests
      cc -O2 -o /out/tests/test_fd_events misc-utils/test_fd_events.c
      compile() {
        cc -O2 -include config.h -I. -Iinclude -DTEST_PROGRAM_"$1" -o "/out/tests/$2" $3 .libs/libcommon.a
      }
      compile SWITCH_ROOT test_switch_root sys-utils/switch_root.c
      compile TTYMSG test_ttymsg term-utils/ttymsg.c
      compile SULOGIN test_sulogin "login-utils/sulogin.c login-utils/sulogin-consoles.c"
    `,
  });
}

// Everything upstream builds by default, except programs for what this kernel
// lacks: swapping, System V IPC, core scheduling, uclamp, zram, rfkill,
// watchdogs, real-time clocks, line disciplines, and memory and CPU hotplug.
export const utilLinux = pkg(() => ({
  name: "util-linux",
  version: pin.version,
  description: "Mount, partition and inspect disks, and other system commands",
  // README.licensing lists more: ISC and GPL-3.0-or-later are only in rfkill
  // and hwclock, and EUPL-1.2 only in coresched, which aren't installed.
  license:
    "GPL-2.0-or-later AND GPL-2.0-only AND GPL-1.0-or-later AND LGPL-2.1-or-later AND " +
    "BSD-2-Clause AND BSD-3-Clause AND BSD-4-Clause-UC AND MIT",
  // more asks libmagic, which reads file's database.
  dependencies: [busybox, file, ncurses],
  replaces: ["busybox", "coreutils"],
  files: select(built(), "/package"),
}));

/**
 * Upstream's programs for testing code that others only reach as init, on a
 * stuck terminal or as another user.
 */
export const utilLinuxTests = () => select(built(), "/tests");
