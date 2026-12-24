// SPDX-License-Identifier: MIT
// Block storage over a file in the origin private file system.
import { check_sectors } from "../internal/sectors.js";
/**
 * Serves a disk from an OPFS file's sync access handle, which only a
 * dedicated worker can create. Serve the block device from that worker with
 * `serveDevice()`, and attach it to the machine with `workerDevice()`. The
 * file must be whole 512-byte sectors.
 *
 * The storage takes ownership of `access`. A guest flush calls `access.flush()`.
 * Closing a writable disk flushes it before closing the handle. If the size
 * check fails, the handle closes before this function throws.
 *
 * @example Serve a writable OPFS disk from a dedicated worker
 * ```ts
 * const root = await navigator.storage.getDirectory();
 * const file = await root.getFileHandle("data.img");
 * const access = await file.createSyncAccessHandle();
 * serveDevice(self, blockDevice(opfsStorage(access, { writable: true }), { serial: "data" }));
 * ```
 */
export function opfsStorage(access, options = {}) {
    let size;
    try {
        size = access.getSize();
        check_sectors("the OPFS file", size);
    }
    catch (error) {
        access.close();
        throw error;
    }
    const storage = {
        capacity: size,
        read(offset, target) {
            // A read may return fewer bytes than asked for before the end of the file.
            let total = 0;
            while (total < target.byteLength) {
                const count = access.read(target.subarray(total), { at: offset + total });
                if (count === 0)
                    break;
                total += count;
            }
            return total;
        },
        close() {
            access.close();
        },
    };
    if (options.writable) {
        storage.write = (offset, data) => {
            let total = 0;
            while (total < data.byteLength) {
                const count = access.write(data.subarray(total), { at: offset + total });
                if (count === 0)
                    break;
                total += count;
            }
            return total;
        };
        storage.flush = () => access.flush();
        storage.close = () => {
            try {
                access.flush();
            }
            finally {
                access.close();
            }
        };
    }
    return storage;
}
