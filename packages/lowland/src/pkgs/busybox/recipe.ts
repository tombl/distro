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

  MOUNT: true,
  SWITCH_ROOT: true,
  CHROOT: true,
  ASH: true,
  HUSH: false,
  SH_IS_ASH: true,
  SH_IS_HUSH: false,
  SH_IS_NONE: false,
  BASH_IS_ASH: false,
  BASH_IS_HUSH: false,
  BASH_IS_NONE: true,

  BOOTCHARTD: false,
  CONSPY: false,
  CROND: true,
  CRONTAB: true,
  DEVMEM: false,
  FBSPLASH: false,
  FTPD: true,
  FEATURE_FTPD_AUTHENTICATION: false,
  HDPARM: false,
  HEXEDIT: false,
  HTTPD: true,
  IFDOWN: true,
  IFUP: true,
  INETD: false,
  NC: true,
  NSENTER: false,
  SCRIPT: true,
  START_STOP_DAEMON: true,
  SWAPOFF: false,
  SWAPON: false,
  // Linux 7.1 removed the CBQ interface this release's tc still uses.
  TC: false,
  TCPSVD: true,
  TELNETD: false,
  TIME: true,
  TS: true,
  UDPSVD: true,
  WGET: true,

  SENDMAIL: false,
  REFORMIME: false,
  MAKEMIME: false,
  POPMAILDIR: false,

  INIT: false,
  LINUXRC: false,

  RUNSV: false,
  RUNSVDIR: false,
  SVLOGD: false,

  HWCLOCK: false,
  RTCWAKE: false,

  // Processes can't share memory. These need shmget() or shmat().
  FEATURE_IPC_SYSLOG: false,
  LOGREAD: false,
  IPCRM: false,
};

const settings = Object.entries(CONFIG)
  .map(
    ([name, value]) => `CONFIG_${name}=${{ true: "y", false: "n" }[`${value}`] ?? `"${value}"`}\n`,
  )
  .join("");

export default /* @__PURE__ */ pkg(({ filesystem = pkgs.filesystem() }) => ({
  name: "busybox",
  version: pin.version,
  description: "Shell and common Unix commands in one small program",
  license: "GPL-2.0-only",
  src: tree({
    "/": source(pin, {
      patches: [
        host(new URL("./patches/fixdep-no-mmap.patch", import.meta.url)),
        host(new URL("./patches/lineedit-full-row.patch", import.meta.url)),
      ],
    }),
    "/lowland.config": file(settings),
  }),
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
