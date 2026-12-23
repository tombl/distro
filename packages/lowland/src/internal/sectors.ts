// SPDX-License-Identifier: MIT

// Block devices count their capacity in whole sectors, and dropping a partial
// final sector would truncate whatever the disk holds.
const SECTOR_SIZE = 512;

/**
 * Throws if `size` bytes are not whole sectors. `subject` names the disk in
 * the error, such as "the blob".
 */
export function check_sectors(subject: string, size: number): void {
  if (size % SECTOR_SIZE !== 0) {
    throw new Error(
      `${subject} is not a disk image: got ${size} bytes, which is not a multiple of ${SECTOR_SIZE}`,
    );
  }
}
