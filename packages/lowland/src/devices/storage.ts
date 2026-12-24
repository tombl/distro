// SPDX-License-Identifier: MIT

// Block storage over bytes the host already holds. This knows nothing about
// filesystems. Its only check is one that holds for any disk: a disk is whole
// sectors. OPFS is in lowland/browser.

import { check_sectors } from "../internal/sectors.ts";
import type { BlockStorage } from "./block.ts";

/** Options for storage that the guest may be allowed to write. */
export interface StorageOptions {
  /**
   * Lets the guest write to the disk. Without it the storage has no
   * `write()` or `flush()`, so the block device is read-only, whatever the
   * underlying bytes allow. Defaults to `false`.
   */
  readonly writable?: boolean;
}

/**
 * Serves a disk held in memory. A writable disk is modified in place, so
 * the caller sees the guest's writes in `bytes`, including after the machine
 * exits. `bytes` must be whole 512-byte sectors.
 *
 * @example Keep a writable disk across reboots
 * ```ts
 * blockDevice(memoryStorage(bytes, { writable: true }), { serial: "data" })
 * ```
 */
export function memoryStorage(bytes: Uint8Array, options: StorageOptions = {}): BlockStorage {
  check_sectors("the byte array", bytes.byteLength);
  const storage: BlockStorage = {
    capacity: bytes.byteLength,
    read(offset, target) {
      const source = bytes.subarray(offset, offset + target.byteLength);
      target.set(source);
      return source.byteLength;
    },
  };
  if (options.writable) {
    storage.write = (offset, data) => {
      const length = Math.max(0, Math.min(data.byteLength, bytes.byteLength - offset));
      if (length) bytes.set(data.subarray(0, length), offset);
      return length;
    };
    storage.flush = () => {};
  }
  return storage;
}
