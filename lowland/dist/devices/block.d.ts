import { type Device } from "../machine/device.ts";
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
export declare function blockDevice(storage: BlockStorage): Device;
export {};
