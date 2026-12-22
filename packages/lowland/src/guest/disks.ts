// SPDX-License-Identifier: MIT

import type { Guest } from "./agent.ts";
import { E, SystemError } from "./abi.ts";

/**
 * Every block device that has a serial, by serial. A serial is compared
 * exactly: virtio-blk's sysfs attribute is the ID up to its first NUL, with
 * no newline, and printable spaces are part of it.
 */
export async function find_disks(guest: Guest): Promise<Map<string, string[]>> {
  const disks = new Map<string, string[]>();
  for await (const entry of guest.fs.readDir("/sys/block")) {
    let serial: string;
    try {
      serial = await guest.fs.readTextFile(`/sys/block/${entry.name}/serial`);
    } catch (error) {
      // Only virtio block devices have a serial.
      if (error instanceof SystemError && error.code === "ENOENT") continue;
      throw error;
    }
    if (serial) disks.set(serial, [...(disks.get(serial) ?? []), `/dev/${entry.name}`]);
  }
  return disks;
}

/** The one device with `serial` among `disks`. */
export function disk_with_serial(disks: Map<string, string[]>, serial: string): string {
  const devices = disks.get(serial) ?? [];
  if (devices.length > 1) {
    throw new Error(
      `more than one disk has the serial ${JSON.stringify(serial)}: ${devices.join(", ")}`,
    );
  }
  if (!devices[0]) throw new SystemError(E.NODEV);
  return devices[0];
}
