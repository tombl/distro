// SPDX-License-Identifier: MIT

// One read-only disk laid out from parts, such as an EROFS image's metadata
// and the segments it points into. Portable: no Node or browser APIs.

import type { BlockStorage } from "../machine/virtio/block.ts";

// Block devices count their capacity in whole sectors.
const SECTOR_SIZE = 512;

function is_block_storage(source: object): source is BlockStorage {
  return typeof (source as Partial<BlockStorage>).read === "function" && "capacity" in source;
}

/** One part of the disk {@link concatStorage} assembles. */
type StoragePart = Uint8Array | Blob | BlockStorage;

/** Options for {@link concatStorage}. */
interface ConcatStorageOptions {
  /** Each part is padded with zeros to a multiple of this many bytes. Defaults to 4096. */
  readonly blockSize?: number;
}

interface Placed {
  start: number;
  /** The part's own bytes, before its padding. */
  size: number;
  read(offset: number, target: Uint8Array): MaybePromise<number>;
  close?(): MaybePromise<void>;
}

type MaybePromise<T> = T | Promise<T>;

function place_part(part: StoragePart, start: number): Placed {
  if (part instanceof Uint8Array) {
    return {
      start,
      size: part.byteLength,
      read(offset, target) {
        const source = part.subarray(offset, offset + target.byteLength);
        target.set(source);
        return source.byteLength;
      },
    };
  }
  if (part instanceof Blob) {
    return {
      start,
      size: part.size,
      async read(offset, target) {
        const slice = part.slice(offset, offset + target.byteLength);
        const bytes = new Uint8Array(await slice.arrayBuffer());
        target.set(bytes);
        return bytes.byteLength;
      },
    };
  }
  if (!is_block_storage(part)) {
    throw new TypeError("a disk part must be bytes, a blob, or block storage");
  }
  return {
    start,
    size: part.capacity,
    read: (offset, target) => part.read(offset, target),
    close: part.close && (() => part.close!()),
  };
}

/**
 * Lays parts end to end as one read-only disk, without copying them. Each
 * part is padded with zeros to whole blocks, and so is any part that reads
 * short. This is how a disk from `mountImage()` or `mergeImages()` in
 * `lowland/erofs` is assembled from its metadata and segments. A blob is
 * read a range at a time, so a file opened with Node's `openAsBlob()` is
 * read on demand, whatever its size. Closing the disk closes each block
 * storage part.
 *
 * @example Serve a merged EROFS disk to the guest
 * ```ts
 * const disk = concatStorage([merged.metadata, base, app]);
 * blockDevice(disk, { serial: "root" })
 * ```
 */
export function concatStorage(
  parts: readonly StoragePart[],
  options: ConcatStorageOptions = {},
): BlockStorage {
  const block_size = options.blockSize ?? 4096;
  if (!Number.isSafeInteger(block_size) || block_size <= 0 || block_size % SECTOR_SIZE) {
    throw new RangeError(
      `block size must be a positive multiple of ${SECTOR_SIZE}, got ${block_size}`,
    );
  }
  const placed: Placed[] = [];
  let capacity = 0;
  for (const part of parts) {
    const p = place_part(part, capacity);
    placed.push(p);
    capacity += Math.ceil(p.size / block_size) * block_size;
  }

  // The last part that starts at or before `offset`.
  const find = (offset: number) => {
    let low = 0;
    let high = placed.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (placed[middle]!.start <= offset) low = middle;
      else high = middle - 1;
    }
    return low;
  };

  const read = async (offset: number, target: Uint8Array): Promise<number> => {
    const end = Math.min(offset + target.byteLength, capacity);
    if (offset >= end) return 0;
    const reads: Promise<void>[] = [];
    for (let i = find(offset); i < placed.length && placed[i]!.start < end; i++) {
      const p = placed[i]!;
      const from = Math.max(offset, p.start);
      const to = Math.min(end, p.start + p.size);
      // Padding, or a part that ends before this range.
      const data_end = Math.max(from, to);
      const padding_end = Math.min(end, placed[i + 1]?.start ?? capacity);
      target.fill(0, data_end - offset, padding_end - offset);
      if (from >= to) continue;
      const piece = target.subarray(from - offset, to - offset);
      reads.push(
        Promise.resolve(p.read(from - p.start, piece)).then((count) => {
          piece.fill(0, Math.max(0, count));
        }),
      );
    }
    await Promise.all(reads);
    return end - offset;
  };

  return {
    capacity,
    read,
    async readv(offset, targets) {
      let at = offset;
      const reads = targets.map((target) => {
        const read_at = at;
        at += target.byteLength;
        return read(read_at, target);
      });
      return (await Promise.all(reads)).reduce((sum, count) => sum + count, 0);
    },
    async close() {
      await Promise.all(placed.map((p) => p.close?.()));
    },
  };
}
