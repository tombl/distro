// SPDX-License-Identifier: MIT

import { opfsStorage } from "lowland/browser/storage.js";
import { blockDevice } from "lowland/devices/block.js";
import { serveDevice, serveDeviceError } from "lowland/virtio/remote.js";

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

// A setup failure, such as the disk being open in another tab, must reach
// workerDevice() on the page with its name and message.
try {
  const access = await openAccessHandle(configuration.handle);
  if (configuration.capacity !== undefined) access.truncate(configuration.capacity);
  const { serial } = configuration;
  serveDevice(self, blockDevice(opfsStorage(access, { writable: true }), { serial }));
} catch (error) {
  serveDeviceError(self, error);
}
