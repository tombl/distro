// SPDX-License-Identifier: MIT

// The system that the guest and browser tests boot.

import { exec, merge, symlink, tree } from "../src/build/index.ts";
import { busybox, lib } from "../src/pkgs/index.ts";

const directory = tree({});

/** BusyBox, and the directories a system mounts on. */
export const busybox_system = merge(
  tree({
    "/": busybox(),
    "/dev": directory,
    // The kernel writes the nameserver from ip= there.
    "/etc/resolv.conf": symlink("../proc/net/pnp"),
    "/mnt": directory,
    "/proc": directory,
    "/root": directory,
    "/run": directory,
    "/sys": directory,
  }),
  exec({
    label: "tmp",
    root: lib.seed,
    env: lib.BUILD_ENV,
    argv: ["mkdir", "-p", "-m", "1777", "/out/tmp"],
  }),
);

export const busybox_image = lib.erofs(busybox_system);
