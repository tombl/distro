// SPDX-License-Identifier: MIT

import { Struct, U32LE, U64LE } from "../bytes/index.ts";
import { assert } from "../assert.ts";
import {
  type VirtioContext,
  type VirtioDevice,
  virtioDevice,
  type VirtioDriver,
  type Virtqueue,
  type VirtqueueChain,
} from "../virtio/index.ts";

const BlockDeviceFeatures = {
  SEG_MAX: 1n << 2n,
  RO: 1n << 5n,
  FLUSH: 1n << 9n,
} as const;

// The most data segments the guest may put in one request. Indirect
// descriptors let a request carry more than the ring holds.
const SEG_MAX = 128;

// The device ID is NUL-padded ASCII, unterminated when it fills all 20 bytes.
const ID_BYTES = 20;

class BlockDeviceConfig extends Struct({ capacity: U64LE, size_max: U32LE, seg_max: U32LE }) {}

class BlockDeviceRequest extends Struct({
  type: U32LE,
  reserved: U32LE,
  sector: U64LE,
}) {}

const BlockDeviceRequestType = {
  IN: 0,
  OUT: 1,
  FLUSH: 4,
  GET_ID: 8,
} as const;

const BlockDeviceStatus = {
  OK: 0,
  IOERR: 1,
  UNSUPP: 2,
} as const;

type MaybePromise<T> = T | Promise<T>;

/**
 * The storage behind a block device.
 *
 * The arrays passed to storage are the guest's own memory. Use them only
 * until the returned promise settles: a guest reset waits for that, then
 * reuses the memory.
 *
 * A call that throws or rejects, or moves fewer bytes than asked, fails only
 * its request: the guest sees an I/O error (EIO) and the device carries on.
 */
export interface BlockStorage {
  /** Reads into `target` at `offset`, returning the bytes read. */
  read(offset: number, target: Uint8Array): MaybePromise<number>;
  /** Writes `data` at `offset`, returning the bytes written. Without it the device is read-only. */
  write?(offset: number, data: Uint8Array): MaybePromise<number>;
  /**
   * Reads consecutive bytes at `offset` into each of `targets` in turn,
   * returning the bytes read. Optional: without it, a request split across
   * guest memory takes one `read()` per contiguous piece.
   */
  readv?(offset: number, targets: readonly Uint8Array[]): MaybePromise<number>;
  /** Writes each of `sources` in turn at `offset`, returning the bytes written. Optional, like `readv`. */
  writev?(offset: number, sources: readonly Uint8Array[]): MaybePromise<number>;
  /**
   * Flushes completed writes. Its presence advertises the flush feature.
   * Requests may be in flight concurrently, but a flush is only issued once
   * every write requested before it has completed.
   */
  flush?(): MaybePromise<void>;
  /** Releases storage resources when the device closes. */
  close?(): MaybePromise<void>;
  /** Total size in bytes. */
  capacity: number;
}

/** Options for {@link blockDevice}. */
export interface BlockDeviceOptions {
  /**
   * The disk's serial number, which the guest reads from
   * `/sys/block/vdX/serial`. It identifies the disk regardless of the order
   * the guest discovered its devices in: the guest agent links the disk at
   * `/dev/disk/by-id/virtio-<serial>`. At most 20 characters from
   * `[0-9A-Za-z#+.:=@_-]`, so that it can name a file. Defaults to empty.
   */
  serial?: string;
}

function encode_serial(serial: string) {
  assert(
    /^[0-9A-Za-z#+.:=@_-]{0,20}$/.test(serial),
    "block device serial must be at most 20 characters from [0-9A-Za-z#+.:=@_-]",
  );
  const id = new Uint8Array(ID_BYTES);
  id.set(new TextEncoder().encode(serial));
  return id;
}

/** Merges segments that are adjacent in memory into single views. */
function runs(segments: readonly Uint8Array[]) {
  const merged: Uint8Array[] = [];
  for (const segment of segments) {
    if (segment.byteLength === 0) continue;
    const last = merged.at(-1);
    if (
      last &&
      last.buffer === segment.buffer &&
      last.byteOffset + last.byteLength === segment.byteOffset
    ) {
      merged[merged.length - 1] = new Uint8Array(
        last.buffer,
        last.byteOffset,
        last.byteLength + segment.byteLength,
      );
    } else {
      merged.push(segment);
    }
  }
  return merged;
}

/**
 * Moves a request's segments with as few storage calls as possible: one call
 * for one contiguous run or a vectored call, otherwise one call per run.
 * Returns the bytes moved, stopping at the first short call.
 */
async function transfer(
  offset: number,
  segments: readonly Uint8Array[],
  single: (offset: number, array: Uint8Array) => MaybePromise<number>,
  vectored: ((offset: number, arrays: readonly Uint8Array[]) => MaybePromise<number>) | undefined,
) {
  const pieces = runs(segments);
  if (pieces.length === 1) return single(offset, pieces[0]!);
  if (vectored) return vectored(offset, pieces);
  let moved = 0;
  for (const piece of pieces) {
    const n = await single(offset + moved, piece);
    moved += n;
    if (n !== piece.byteLength) break;
  }
  return moved;
}

/**
 * Resolves to null if storage failed. A storage failure fails only its
 * request, which the guest sees as EIO: it is not the machine's failure.
 */
async function settle<T>(operation: () => MaybePromise<T>): Promise<T | null> {
  try {
    return await operation();
  } catch {
    return null;
  }
}

class BlockDriver implements VirtioDriver {
  readonly id = 2;
  readonly queues = 1;
  readonly features: bigint;
  readonly config = new Uint8Array(BlockDeviceConfig.size);
  readonly #context: VirtioContext;
  readonly #storage: BlockStorage;
  /** Writes in flight, which a flush must wait for. */
  readonly #writes = new Set<Promise<number>>();
  /** The advertised capacity in bytes: whole sectors only. */
  readonly #capacity: bigint;
  readonly #id: Uint8Array;

  constructor(context: VirtioContext, storage: BlockStorage, id: Uint8Array) {
    const fields = new BlockDeviceConfig(this.config);
    const sectors = BigInt(Math.floor(storage.capacity / 512));
    fields.capacity = sectors;
    fields.seg_max = SEG_MAX;
    this.features = BlockDeviceFeatures.SEG_MAX;
    if (storage.flush) this.features |= BlockDeviceFeatures.FLUSH;
    if (!storage.write) this.features |= BlockDeviceFeatures.RO;
    this.#context = context;
    this.#storage = storage;
    this.#capacity = sectors * 512n;
    this.#id = id;
  }

  kick(_index: number, queue: Virtqueue) {
    // Requests are independent: start each one now and let them complete in
    // any order, rather than holding later chains behind slow storage.
    for (const chain of queue) this.#context.waitUntil(this.#request(chain));
  }

  async #request(chain: VirtqueueChain) {
    const storage = this.#storage;
    const descs = [...chain];
    const header = descs[0];
    const status = descs[descs.length - 1];
    const data = descs.slice(1, -1);
    const segments = data.map((desc) => desc.array);

    assert(header && !header.writable, "header must be readonly");
    assert(status && status.writable, "status must be writable");
    // Virtio allows other layouts; taking one for this would corrupt the data.
    assert(header.array.byteLength === BlockDeviceRequest.size, "header must be on its own");
    assert(status.array.byteLength === 1, "status must be on its own");

    // The header is guest memory: read it before anything can await.
    const request = new BlockDeviceRequest(header.array.slice());
    const length = segments.reduce((total, array) => total + array.byteLength, 0);
    // Storage sees only the advertised sectors, in at most SEG_MAX segments.
    // Checked in bigint, so the offset below is exact.
    const start = request.sector * 512n;
    const valid = data.length <= SEG_MAX && start + BigInt(length) <= this.#capacity;
    const offset = Number(start);
    let result: number = BlockDeviceStatus.OK;
    let n = 0;
    switch (request.type) {
      case BlockDeviceRequestType.IN: {
        assert(
          data.every((desc) => desc.writable),
          "data must be writable when IN",
        );
        if (!valid) {
          result = BlockDeviceStatus.IOERR;
          break;
        }
        if (length === 0) break;
        const read = await settle(() =>
          transfer(
            offset,
            segments,
            (at, target) => storage.read(at, target),
            storage.readv && ((at, targets) => storage.readv!(at, targets)),
          ),
        );
        if (read !== length) result = BlockDeviceStatus.IOERR;
        else n = length;
        break;
      }
      case BlockDeviceRequestType.OUT: {
        assert(
          data.every((desc) => !desc.writable),
          "data must be readonly when OUT",
        );
        const write = storage.write;
        if (!write) {
          result = BlockDeviceStatus.UNSUPP;
          break;
        }
        if (!valid) {
          result = BlockDeviceStatus.IOERR;
          break;
        }
        if (length === 0) break;
        // Registered before awaiting, so a flush queued after this request
        // waits for it.
        const written = transfer(
          offset,
          segments,
          (at, source) => write.call(storage, at, source),
          storage.writev && ((at, sources) => storage.writev!(at, sources)),
        );
        this.#writes.add(written);
        try {
          if ((await settle(() => written)) !== length) result = BlockDeviceStatus.IOERR;
        } finally {
          this.#writes.delete(written);
        }
        break;
      }
      case BlockDeviceRequestType.FLUSH: {
        const flush = storage.flush;
        if (!flush) {
          result = BlockDeviceStatus.UNSUPP;
          break;
        }
        await Promise.allSettled(this.#writes);
        if ((await settle(() => flush.call(storage))) === null) {
          result = BlockDeviceStatus.IOERR;
        }
        break;
      }
      case BlockDeviceRequestType.GET_ID:
        assert(
          data.every((desc) => desc.writable),
          "data must be writable when GET_ID",
        );
        for (const segment of segments) {
          const piece = this.#id.subarray(n, n + segment.byteLength);
          segment.set(piece);
          n += piece.byteLength;
        }
        break;
      default:
        console.error("unknown request type", request.type);
        result = BlockDeviceStatus.UNSUPP;
    }

    status.array[0] = result;
    chain.release(n);
  }

  close() {
    return this.#storage.close?.();
  }
}

/**
 * A virtio block device backed by a storage object.
 *
 * @example Serve a read-only root filesystem image
 * ```ts
 * blockDevice(
 *   {
 *     capacity: rootfs.byteLength,
 *     read(offset, target) {
 *       const source = rootfs.subarray(offset, offset + target.byteLength);
 *       target.set(source);
 *       return source.byteLength;
 *     },
 *   },
 *   { serial: "root" },
 * )
 * ```
 */
export function blockDevice(storage: BlockStorage, options: BlockDeviceOptions = {}): VirtioDevice {
  // Byte offsets up to the capacity must be exact JavaScript numbers.
  assert(
    storage.capacity >= 0 && storage.capacity <= Number.MAX_SAFE_INTEGER,
    "block storage capacity must be a safe integer number of bytes",
  );
  const id = encode_serial(options.serial ?? "");
  return virtioDevice((context) => new BlockDriver(context, storage, id));
}
