// SPDX-License-Identifier: MIT

import { platform } from "../guest/platform.ts";
import { memoryStorage } from "../machine/disk.ts";
import type { BlockStorage } from "../machine/virtio/block.ts";

/**
 * Read-only storage for the packaged EROFS image with BusyBox, apk and CA
 * certificates. Attach it with `blockDevice(await rootImage())`. Mount it
 * read-only in the guest or use it as the lower directory of an overlay.
 */
export async function rootImage(): Promise<BlockStorage> {
  const url = new URL("../../assets/rootfs.erofs", import.meta.url);
  const { bytes, content_type } = await platform.load_asset(url);
  if (content_type?.startsWith("text/html")) {
    throw new Error(`expected an EROFS image at ${url}, received HTML`);
  }
  return memoryStorage(bytes);
}
