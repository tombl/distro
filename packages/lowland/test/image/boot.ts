// SPDX-License-Identifier: MIT

import type { TestContext } from "node:test";
import { blockDevice, type BlockStorage } from "../../src/devices/index.ts";
import { bootMachine } from "../../src/machine/index.ts";
import { guestAgent, MountFlags } from "../../src/guest/index.ts";
import { mount_overlay } from "../../src/internal/overlay.ts";

export interface ImageBootOptions {
  /** The image's filesystem. Defaults to `"erofs"`. */
  type?: string;
  /**
   * Mount the image read-write as the root, rather than read-only beneath a
   * writable tmpfs overlay. The storage must be writable.
   */
  writable?: boolean;
}

/**
 * Boots `storage` as the root of a one-CPU machine, with
 * tmpfs at `/run` and `/tmp`. The machine ends with the test.
 */
export async function bootImage(
  t: TestContext,
  storage: BlockStorage,
  options: ImageBootOptions = {},
) {
  const { type = "erofs", writable = false } = options;
  const agent = guestAgent();
  const machine = await bootMachine({
    cpus: 1,
    devices: [blockDevice(storage, { serial: "root" }), agent],
  });
  t.after(() => machine[Symbol.asyncDispose]());
  const guest = await agent.init(machine);
  if (writable) {
    await guest.fs.mkdir("/system");
    await guest.mount("/dev/disk/by-id/virtio-root", "/system", { type });
  } else {
    await guest.fs.mkdir("/lower");
    await guest.mount("/dev/disk/by-id/virtio-root", "/lower", { type, flags: MountFlags.RDONLY });
    await mount_overlay(guest, "/system", ["/lower"], "/rw");
  }
  await guest.enterRoot("/system");
  for (const [path, mode] of [
    ["/run", "0755"],
    ["/tmp", "1777"],
  ] as const) {
    await guest.fs.mkdir(path, { recursive: true });
    await guest.mount("tmpfs", path, { type: "tmpfs", data: `mode=${mode}` });
  }
  return { guest, machine };
}
