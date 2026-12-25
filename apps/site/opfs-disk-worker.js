// SPDX-License-Identifier: MIT

import { blockDevice } from "lowland/devices";
import { serveDevice, serveDeviceError } from "lowland/machine";

const configuration = await new Promise((resolve) =>
  addEventListener("message", (event) => resolve(event.data), { once: true }),
);

async function openAccessHandle(handle) {
  // A navigation may start the replacement worker while the old page's worker
  // is still releasing its exclusive OPFS lock. Retry only that lock conflict;
  // every other initialization error must remain visible to workerDevice().
  for (let attempt = 0; ; attempt++) {
    try {
      return await handle.createSyncAccessHandle();
    } catch (error) {
      if (error?.name !== "NoModificationAllowedError" || attempt === 7) throw error;
      await new Promise((resolve) => setTimeout(resolve, 10 * 2 ** attempt));
    }
  }
}

// Takes the first capacity that the browser has room for. After WebKit refused
// one, it can refuse smaller ones too, so skip those that its estimate rules
// out; it also reserves up to 128 MiB more than a file's size. Chromium's
// estimate can be far too high, and it either throws for a capacity that is too
// large or leaves the file as it was. Firefox throws an error of its own.
async function resize(access, capacities) {
  const { quota, usage } = await navigator.storage.estimate();
  const room = quota - usage + access.getSize() - 128 * 1024 * 1024;
  let cause;
  for (const capacity of capacities) {
    if (capacity > room) continue;
    try {
      access.truncate(capacity);
    } catch (error) {
      cause = error;
    }
    if (access.getSize() === capacity) return;
  }
  throw new Error("The browser has no room for a disk", { cause });
}

// A setup failure, such as the disk being open in another tab, must reach
// workerDevice() on the page with its name and message.
try {
  const access = await openAccessHandle(configuration.handle);
  if (configuration.capacities) await resize(access, configuration.capacities);
  const capacity = access.getSize();

  serveDevice(
    self,
    blockDevice({
      capacity,
      read(offset, target) {
        let read = 0;
        while (read < target.byteLength) {
          const n = access.read(target.subarray(read), { at: offset + read });
          if (n === 0) break;
          read += n;
        }
        return read;
      },
      write(offset, data) {
        let written = 0;
        while (written < data.byteLength) {
          const n = access.write(data.subarray(written), { at: offset + written });
          if (n === 0) break;
          written += n;
        }
        return written;
      },
      flush() {
        access.flush();
      },
      close() {
        try {
          access.flush();
        } finally {
          access.close();
        }
      },
    }),
  );
} catch (error) {
  serveDeviceError(self, error);
}
