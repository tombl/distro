// SPDX-License-Identifier: MIT
import { assert } from "../internal/assert.js";
import { virtioDevice } from "../virtio/index.js";
/** Feed the guest randomness pool from `crypto.getRandomValues`. */
export function entropyDevice() {
    // Web Crypto refuses shared memory, and accepts at most 64 KiB per call.
    const random = new Uint8Array(65536);
    return virtioDevice(() => ({
        id: 4,
        queues: 1,
        kick(_index, queue) {
            for (const chain of queue) {
                let written = 0;
                for (const { array, writable } of chain) {
                    assert(writable, "entropy buffer must be writable");
                    for (let offset = 0; offset < array.byteLength; offset += random.byteLength) {
                        const bytes = random.subarray(0, array.byteLength - offset);
                        array.set(crypto.getRandomValues(bytes), offset);
                    }
                    written += array.byteLength;
                }
                chain.release(written);
            }
        },
    }));
}
