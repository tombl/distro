// SPDX-License-Identifier: MIT
// Block storage over bytes the host already holds. This knows nothing about
// filesystems. Its only check is one that holds for any disk: a disk is whole
// sectors. OPFS is in lowland/browser.
import { check_sectors } from "../internal/sectors.js";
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
export function memoryStorage(bytes, options = {}) {
    check_sectors("the byte array", bytes.byteLength);
    const storage = {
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
            if (length)
                bytes.set(data.subarray(0, length), offset);
            return length;
        };
        storage.flush = () => { };
    }
    return storage;
}
