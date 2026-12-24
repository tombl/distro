// SPDX-License-Identifier: MIT

import type { BlockStorage } from "../devices/index.ts";

/**
 * Passes on each write or flush of `storage` that fails. The guest cannot be
 * asked instead: Linux writes most data after the program that wrote it has
 * moved on, and tells only a program that syncs the same file. So `mkfs`,
 * `umount` and a clean shutdown can all succeed on a disk that lost data.
 */
export function watch_writes(storage: BlockStorage, on_error: (error: unknown) => void) {
  const { write, flush } = storage;
  const watched = async <T>(run: () => T | Promise<T>) => {
    try {
      return await run();
    } catch (error) {
      on_error(error);
      throw error;
    }
  };
  if (write) storage.write = (offset, data) => watched(() => write(offset, data));
  if (flush) storage.flush = () => watched(flush);
  return storage;
}
