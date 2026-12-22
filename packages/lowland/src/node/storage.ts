// SPDX-License-Identifier: MIT

// Block storage over a file, read and written on demand.

import { type FileHandle, open } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { check_sectors, type StorageOptions } from "../machine/disk.ts";
import type { BlockStorage } from "../machine/virtio/block.ts";

function handle_storage(
  handle: FileHandle,
  size: number,
  writable: boolean | undefined,
): BlockStorage {
  const storage: BlockStorage = {
    capacity: size,
    async read(offset, target) {
      // A read may return fewer bytes than asked for before the end of the file.
      let total = 0;
      while (total < target.byteLength) {
        const { bytesRead } = await handle.read(
          target,
          total,
          target.byteLength - total,
          offset + total,
        );
        if (bytesRead === 0) break;
        total += bytesRead;
      }
      return total;
    },
  };
  if (writable) {
    storage.write = async (offset, data) => {
      let total = 0;
      while (total < data.byteLength) {
        const { bytesWritten } = await handle.write(
          data,
          total,
          data.byteLength - total,
          offset + total,
        );
        if (bytesWritten === 0) break;
        total += bytesWritten;
      }
      return total;
    };
    storage.flush = () => handle.datasync();
  }
  return storage;
}

/**
 * Serves a disk from a file, reading only the blocks the guest touches.
 * The file must be whole 512-byte sectors.
 *
 * A path or `file:` URL is opened for reading, or for reading and writing
 * when `writable`, and closed with the storage, or at once if it is not a
 * disk. A `FileHandle` is borrowed: it stays open after the storage closes,
 * and must already be open for writing if the storage is writable. A guest
 * flush calls `datasync()`.
 *
 * @example Serve a writable disk image
 * ```ts
 * import { blockDevice } from "lowland/machine"
 * import { fileStorage } from "lowland/node"
 *
 * blockDevice(await fileStorage("data.ext4", { writable: true }), { serial: "data" })
 * ```
 */
export async function fileStorage(
  file: string | URL | FileHandle,
  options: StorageOptions = {},
): Promise<BlockStorage> {
  const { writable } = options;
  if (typeof file !== "string" && !(file instanceof URL)) {
    const { size } = await file.stat();
    check_sectors("the file handle", size);
    return handle_storage(file, size, writable);
  }
  const handle = await open(file, writable ? "r+" : "r");
  try {
    const { size } = await handle.stat();
    check_sectors(file instanceof URL ? fileURLToPath(file) : file, size);
    const storage = handle_storage(handle, size, writable);
    storage.close = () => handle.close();
    return storage;
  } catch (error) {
    await handle.close();
    throw error;
  }
}
