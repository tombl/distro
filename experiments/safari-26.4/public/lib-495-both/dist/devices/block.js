// SPDX-License-Identifier: MIT
import { Struct, U32LE, U64LE } from "../bytes/index.js";
import { assert } from "../internal/assert.js";
import { virtioDevice, } from "../virtio/index.js";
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
// The device ID is NUL-padded ASCII, unterminated when it fills all 20 bytes.
const ID_BYTES = 20;
function encode_serial(serial) {
    assert(/^[0-9A-Za-z#+.:=@_-]{0,20}$/.test(serial), "block device serial must be at most 20 characters from [0-9A-Za-z#+.:=@_-]");
    const id = new Uint8Array(ID_BYTES);
    id.set(new TextEncoder().encode(serial));
    return id;
}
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
function sector_count(capacity) {
    // Byte offsets up to the capacity must be exact JavaScript numbers.
    assert(capacity >= 0 && capacity <= Number.MAX_SAFE_INTEGER, "block storage capacity must be a safe integer number of bytes");
    return BigInt(Math.floor(capacity / 512));
}
class BlockDriver {
    id = 2;
    queues = 1;
    features;
    config = new Uint8Array(BlockDeviceConfig.size);
    #context;
    #storage;
    /** Writes in flight, which a flush must wait for. */
    #writes = new Set();
    /** The advertised capacity in bytes: whole sectors only. */
    #capacity;
    #id;
    constructor(context, storage, options) {
        const fields = new BlockDeviceConfig(this.config);
        const sectors = sector_count(storage.capacity);
        fields.capacity = sectors;
        fields.seg_max = SEG_MAX;
        this.features =
            BlockDeviceFeatures.SEG_MAX |
                (storage.flush ? BlockDeviceFeatures.FLUSH : 0n) |
                (storage.write ? 0n : BlockDeviceFeatures.RO);
        this.#context = context;
        this.#storage = storage;
        this.#capacity = sectors * 512n;
        this.#id = encode_serial(options.serial ?? "");
    }
    refreshCapacity() {
        const sectors = sector_count(this.#storage.capacity);
        if (sectors * 512n === this.#capacity)
            return;
        this.#capacity = sectors * 512n;
        new BlockDeviceConfig(this.config).capacity = sectors;
        this.#context.updateConfig();
    }
    kick(_index, queue) {
        // Requests are independent: start each one now and let them complete in
        // any order, rather than holding later chains behind slow storage.
        for (const chain of queue)
            this.#context.waitUntil(this.#request(chain));
    }
    async #request(chain) {
        const storage = this.#storage;
        const descs = [...chain];
        const header = descs[0];
        const status = descs[descs.length - 1];
        const data = descs.slice(1, -1);
        const segments = data.map((desc) => desc.array);
        assert(header && !header.writable, "header must be readonly");
        assert(header.array.byteLength === BlockDeviceRequest.size, `header size is ${header.array.byteLength}`);
        assert(status && status.writable, "status must be writable");
        assert(status.array.byteLength === 1, `status size is ${status.array.byteLength}`);
        // The header is guest memory: read it before anything can await.
        const request = new BlockDeviceRequest(header.array.slice());
        const length = segments.reduce((total, array) => total + array.byteLength, 0);
        // Storage sees only the advertised sectors, in at most SEG_MAX segments.
        // Checked in bigint, so the offset below is exact.
        const start = request.sector * 512n;
        const valid = data.length <= SEG_MAX && start + BigInt(length) <= this.#capacity;
        const offset = Number(start);
        let result = BlockDeviceStatus.OK;
        // Bytes of the writable payload initialized from its start.
        let filled = 0;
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
                filled = Math.min(read ?? 0, length);
                if (read !== length)
                    result = BlockDeviceStatus.IOERR;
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
            case BlockDeviceRequestType.GET_ID: {
                assert(data.every((desc) => desc.writable), "data must be writable when GET_ID");
                // The guest's buffer is not zeroed, so write the padding too.
                let n = 0;
                for (const segment of segments) {
                    const piece = this.#id.subarray(n, n + segment.byteLength);
                    segment.set(piece);
                    n += piece.byteLength;
                }
                filled = n;
                break;
            }
            default:
                console.error("unknown request type", request.type);
                result = BlockDeviceStatus.UNSUPP;
        }
        // The used length covers every writable buffer through the status byte
        // that ends them, so a driver can rely on the status. Each byte it
        // covers must be initialized, so the payload past what the request
        // filled is zeroed: a short or rejected read, padding past the ID, or an
        // unsupported request's writable buffers.
        let offset_in_payload = 0;
        let written = 1;
        for (const desc of data) {
            if (!desc.writable)
                continue;
            const segment = desc.array;
            const start = Math.max(0, filled - offset_in_payload);
            if (start < segment.byteLength)
                segment.fill(0, start);
            offset_in_payload += segment.byteLength;
            written += segment.byteLength;
        }
        status.array[0] = result;
        chain.release(written);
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
export function blockDevice(storage, options = {}) {
    let driver;
    const device = virtioDevice((context) => (driver = new BlockDriver(context, storage, options)));
    return { ...device, refreshCapacity: () => driver.refreshCapacity() };
}
