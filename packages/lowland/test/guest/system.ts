// SPDX-License-Identifier: MIT

import { blockDevice, memoryStorage } from "../../src/machine/index.ts";
import { MountFlags, type Guest } from "../../src/guest/index.ts";
import { rootfs } from "./assets.ts";

/** The test system is always the first disk. */
export function rootDevice() {
  return blockDevice(memoryStorage(rootfs), { serial: "root" });
}

/** Give each test a writable view of the same immutable image. */
export async function mountRoot(guest: Guest) {
  await guest.fs.mkdir("/lower");
  await guest.mount("/dev/vda", "/lower", { type: "erofs", flags: MountFlags.RDONLY });
  await guest.fs.mkdir("/rw");
  await guest.mount("tmpfs", "/rw", { type: "tmpfs" });
  await guest.fs.mkdir("/rw/upper");
  await guest.fs.mkdir("/rw/work");
  await guest.fs.mkdir("/system");
  await guest.mount("overlay", "/system", {
    type: "overlay",
    data: "lowerdir=/lower,upperdir=/rw/upper,workdir=/rw/work",
  });
  await guest.enterRoot("/system");
  for (const [path, mode] of [
    ["/run", "0755"],
    ["/tmp", "1777"],
  ] as const) {
    await guest.fs.mkdir(path, { recursive: true });
    await guest.mount("tmpfs", path, { type: "tmpfs", data: `mode=${mode}` });
  }
}
