// SPDX-License-Identifier: MIT
import { Struct, U32LE, U64LE } from "../bytes/index.js";
import { assert } from "../assert.js";
import { public_handle } from "../machine/device.js";
import { VirtioDevice } from "../virtio/device.js";
const BlockDeviceFeatures = {
    SEG_MAX: 1n << 2n,
    RO: 1n << 5n,
    FLUSH: 1n << 9n,
};
// The most data segments the guest may put in one request. Indirect
// descriptors let a request carry more than the ring holds.
const SEG_MAX = 128;
class BlockDeviceConfig extends Struct({ capacity: U64LE, size_max: U32LE, seg_max: U32LE }) {
}
class BlockDeviceRequest extends Struct({
    type: U32LE,
    reserved: U32LE,
    sector: U64LE,
}) {
}
const BlockDeviceRequestType = {
    IN: 0,
    OUT: 1,
    FLUSH: 4,
    GET_ID: 8,
};
const BlockDeviceStatus = {
    OK: 0,
    IOERR: 1,
    UNSUPP: 2,
};
/** Merges segments that are adjacent in memory into single views. */
function runs(segments) {
    const merged = [];
    for (const segment of segments) {
        if (segment.byteLength === 0)
            continue;
        const last = merged.at(-1);
        if (last &&
            last.buffer === segment.buffer &&
            last.byteOffset + last.byteLength === segment.byteOffset) {
            merged[merged.length - 1] = new Uint8Array(last.buffer, last.byteOffset, last.byteLength + segment.byteLength);
        }
        else {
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
async function transfer(offset, segments, single, vectored) {
    const pieces = runs(segments);
    if (pieces.length === 1)
        return single(offset, pieces[0]);
    if (vectored)
        return vectored(offset, pieces);
    let moved = 0;
    for (const piece of pieces) {
        const n = await single(offset + moved, piece);
        moved += n;
        if (n !== piece.byteLength)
            break;
    }
    return moved;
}
/**
 * Resolves to null if storage failed. A storage failure fails only its
 * request, which the guest sees as EIO: it is not the machine's failure.
 */
async function settle(operation) {
    try {
        return await operation();
    }
    catch {
        return null;
    }
}
class BlockDevice extends VirtioDevice {
    #storage;
    /** Writes in flight, which a flush must wait for. */
    #writes = new Set();
    /** The advertised capacity in bytes: whole sectors only. */
    #capacity;
    constructor(storage) {
        const config = new Uint8Array(BlockDeviceConfig.size);
        const fields = new BlockDeviceConfig(config);
        const sectors = BigInt(Math.floor(storage.capacity / 512));
        fields.capacity = sectors;
        fields.seg_max = SEG_MAX;
        let features = BlockDeviceFeatures.SEG_MAX;
        if (storage.flush)
            features |= BlockDeviceFeatures.FLUSH;
        if (!storage.write)
            features |= BlockDeviceFeatures.RO;
        // Storage works on guest memory directly; a guest reset waits for it.
        super({ id: 2, queues: 1, features, config, views: true });
        this.#storage = storage;
        this.#capacity = sectors * 512n;
    }
    kick(_vq, queue) {
        // Requests are independent: start each one now and let them complete in
        // any order, rather than holding later chains behind slow storage.
        for (const chain of queue)
            this.spawn(this.#request(chain));
    }
    async #request(chain) {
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
        let result = BlockDeviceStatus.OK;
        let n = 0;
        switch (request.type) {
            case BlockDeviceRequestType.IN: {
                assert(data.every((desc) => desc.writable), "data must be writable when IN");
                if (!valid) {
                    result = BlockDeviceStatus.IOERR;
                    break;
                }
                if (length === 0)
                    break;
                const read = await settle(() => transfer(offset, segments, (at, target) => storage.read(at, target), storage.readv && ((at, targets) => storage.readv(at, targets))));
                if (read !== length)
                    result = BlockDeviceStatus.IOERR;
                else
                    n = length;
                break;
            }
            case BlockDeviceRequestType.OUT: {
                assert(data.every((desc) => !desc.writable), "data must be readonly when OUT");
                const write = storage.write;
                if (!write) {
                    result = BlockDeviceStatus.UNSUPP;
                    break;
                }
                if (!valid) {
                    result = BlockDeviceStatus.IOERR;
                    break;
                }
                if (length === 0)
                    break;
                // Registered before awaiting, so a flush queued after this request
                // waits for it.
                const written = transfer(offset, segments, (at, source) => write.call(storage, at, source), storage.writev && ((at, sources) => storage.writev(at, sources)));
                this.#writes.add(written);
                try {
                    if ((await settle(() => written)) !== length)
                        result = BlockDeviceStatus.IOERR;
                }
                finally {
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
 * blockDevice({
 *   capacity: rootfs.byteLength,
 *   read(offset, target) {
 *     const source = rootfs.subarray(offset, offset + target.byteLength);
 *     target.set(source);
 *     return source.byteLength;
 *   },
 * })
 * ```
 */
export function blockDevice(storage) {
    // Byte offsets up to the capacity must be exact JavaScript numbers.
    assert(storage.capacity >= 0 && storage.capacity <= Number.MAX_SAFE_INTEGER, "block storage capacity must be a safe integer number of bytes");
    return public_handle(new BlockDevice(storage), {});
}
