// SPDX-License-Identifier: MIT

import { assert } from "../util.ts";
import { virtioDevice, type VirtioDevice } from "./device.ts";

/** Feed the guest randomness pool from `crypto.getRandomValues`. */
export function entropyDevice(): VirtioDevice {
  return virtioDevice({
    id: 4,
    queues: 1,
    kick(_index, queue) {
      for (const chain of queue) {
        let n = 0;
        for (const { array, writable } of chain) {
          assert(writable && array.buffer instanceof ArrayBuffer);
          // Web Crypto accepts at most 64 KiB per call.
          for (let i = 0; i < array.length; i += 65536) {
            crypto.getRandomValues(
              new Uint8Array(array.buffer, array.byteOffset + i, Math.min(65536, array.length - i)),
            );
          }
          n += array.byteLength;
        }
        chain.release(n);
      }
    },
  });
}
