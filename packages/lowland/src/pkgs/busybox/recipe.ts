// SPDX-License-Identifier: MIT

import { file, host, tree } from "../../build/value.ts";
import * as pkgs from "../index.ts";
import { pkg } from "../lib/pkg.ts";
import { source } from "../lib/source.ts";
import pin from "./source.json" with { type: "json" };

// Changes to defconfig.
const CONFIG: Readonly<Record<string, boolean | string>> = {
  STATIC: true,
  NOMMU: true,
  STATIC_LIBGCC: false,
  EXTRA_LDLIBS: "c",
  INSTALL_NO_USR: true,

  // sh is ash, the only shell.
  HUSH: false,

  // These start programs with vfork(), which doesn't exist here.
  INIT: false,
  LINUXRC: false,
  INETD: false,
  TELNETD: false,
  REFORMIME: false,
  RUNSV: false,
  RUNSVDIR: false,
  SVLOGD: false,

  // These map a device or a file, or lock memory.
  DEVMEM: false,
  FBSPLASH: false,
  HEXEDIT: false,
  HDPARM: false,

  // The kernel has no swap, real-time clock or virtual consoles.
  SWAPOFF: false,
  SWAPON: false,
  HWCLOCK: false,
  RTCWAKE: false,
  CONSPY: false,

  // Alpine and Debian leave these out too.
  BOOTCHARTD: false,
  POPMAILDIR: false,

  // Linux 7.1 removed the CBQ interface this release's tc still uses.
  TC: false,

  // Processes can't share memory. These need shmget() or shmat().
  FEATURE_IPC_SYSLOG: false,
  LOGREAD: false,
  IPCRM: false,
};

export const settings = Object.entries(CONFIG)
  .map(
    ([name, value]) => `CONFIG_${name}=${{ true: "y", false: "n" }[`${value}`] ?? `"${value}"`}\n`,
  )
  .join("");

export const src = () =>
  tree({
    "/": source(pin, {
      patches: [
        host(new URL("./patches/fixdep-no-mmap.patch", import.meta.url)),
        host(new URL("./patches/lineedit-full-row.patch", import.meta.url)),
      ],
    }),
    "/lowland.config": file(settings),
  });

export default /* @__PURE__ */ pkg(({ filesystem = pkgs.filesystem() }) => ({
  name: "busybox",
  version: pin.version,
  description: "Shell and common Unix commands in one small program",
  license: "GPL-2.0-only",
  src: src(),
  runtimeDeps: [filesystem],
  // The seed has no strip command, so the linker drops the symbol names.
  build: `
    export CFLAGS_busybox=-Wl,--strip-all
    build() { make -j"$CORES" CC=cc HOSTCC=cc AR=ar SKIP_STRIP=y "$@"; }
    # Of the build's own tools, don't compile those that write documentation
    # or draw menus. They need fork(), and nothing here runs them.
    sed -i 's/^hostprogs-y.*/hostprogs-y := fixdep split-include/' scripts/basic/Makefile
    sed -i 's/^hostprogs-y.*/hostprogs-y := conf/' scripts/kconfig/Makefile
    build defconfig
    # A setting is CONFIG_NAME=value or "# CONFIG_NAME is not set".
    sed 's/=.*/[= ]/' lowland.config > changed
    grep -v -f changed .config > unchanged
    cat unchanged lowland.config > .config
    build oldconfig < /dev/null
    build
    build CONFIG_PREFIX="$out/usr" install
    for link in "$out"/usr/sbin/*; do ln -s busybox "$out/usr/bin/\${link##*/}"; done
    rm -r "$out/usr/sbin"
  `,
}));
