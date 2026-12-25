// SPDX-License-Identifier: MIT

import { assert } from "../assert.ts";
import { type VirtioDevice, virtioDevice } from "../virtio/index.ts";

/** A virtio entropy source, feeding the guest's randomness pool from `crypto.getRandomValues`. */
export function entropyDevice(): VirtioDevice {
  return virtioDevice(() => ({
    id: 4,
    queues: 1,
    kick(_index, queue) {
      for (const chain of queue) {
        let n = 0;
        for (const { array, writable } of chain) {
          assert(writable);

          // can't use crypto.getRandomValues on a SharedArrayBuffer
          const arr = new Uint8Array(array.length);
          crypto.getRandomValues(arr);
          array.set(arr);

          n += array.byteLength;
        }
        chain.release(n);
      }
    },
  }));
}
