// SPDX-License-Identifier: MIT

import type { BlockStorage } from "../devices/block.ts";
import { platform } from "../platform.ts";

/**
 * Loads the system image in this package: BusyBox, apk and CA certificates.
 * Attach it with `blockDevice(await rootImage())`. The guest agent starts it,
 * and keeps what the guest writes in memory.
 */
export async function rootImage(): Promise<BlockStorage> {
  const image = await platform.read(new URL("../../rootfs.erofs", import.meta.url));
  return {
    capacity: image.byteLength,
    read(offset, target) {
      const source = image.subarray(offset, offset + target.byteLength);
      target.set(source);
      return source.byteLength;
    },
  };
}
