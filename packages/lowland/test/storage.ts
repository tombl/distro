// SPDX-License-Identifier: MIT

import type { BlockStorage } from "../src/devices/index.ts";

/** A disk in memory. A guest's writes to a writable one change `bytes`. */
export function memory_storage(
  bytes: Uint8Array,
  { writable = false }: { readonly writable?: boolean } = {},
): BlockStorage {
  const storage: BlockStorage = {
    capacity: bytes.length,
    read(offset, target) {
      const source = bytes.subarray(offset, offset + target.length);
      target.set(source);
      return source.length;
    },
  };
  if (!writable) return storage;
  return {
    ...storage,
    write(offset, data) {
      bytes.set(data, offset);
      return data.length;
    },
    flush() {},
  };
}

/** A read-only disk that reads from a blob. */
export function blob_storage(blob: Blob): BlockStorage {
  return {
    capacity: blob.size,
    async read(offset, target) {
      const slice = blob.slice(offset, offset + target.length);
      const bytes = new Uint8Array(await slice.arrayBuffer());
      target.set(bytes);
      return bytes.length;
    },
  };
}
