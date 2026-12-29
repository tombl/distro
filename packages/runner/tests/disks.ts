// SPDX-License-Identifier: MIT
// See packages/lowland/test/disks.ts.
import { merge } from "lowland/build";
import { lib } from "lowland/pkgs";
import { DISK_SIZE, init_script, lifecycle_system, system } from "lowland/test";

export { boot_initramfs } from "lowland/test";
export { default as rootfs } from "../rootfs.ts";

export const console_rootfs = lib.erofs(
  merge(system, init_script(new URL("console-init.sh", import.meta.url))),
);
export const lifecycle_rootfs = lib.ext4(lifecycle_system, { size: DISK_SIZE });
