// SPDX-License-Identifier: MIT

import type { FileSystem } from "./client.ts";

/**
 * Names each disk that has a serial `/dev/disk/by-id/virtio-<serial>`, as
 * udev's 60-persistent-storage.rules does. `/dev/vdX` depends on the order
 * disks were attached in. Disks never come or go while a machine runs, so
 * there is nothing to watch for afterwards.
 */
export async function link_disks(fs: FileSystem): Promise<void> {
  const links = new Map<string, string>();
  for await (const { name } of fs.readDir("/sys/block")) {
    if (!name.startsWith("vd")) continue;
    const serial = await fs.readTextFile(`/sys/block/${name}/serial`);
    if (!serial) continue;
    const other = links.get(serial);
    if (other) throw new Error(`disks ${other} and ${name} have the same serial, ${serial}`);
    links.set(serial, name);
  }
  if (links.size === 0) return;
  await fs.mkdir("/dev/disk/by-id", { recursive: true });
  for (const [serial, name] of links) {
    await fs.symlink(`../../${name}`, `/dev/disk/by-id/virtio-${serial}`);
  }
}
