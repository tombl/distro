// Devices with the cheapest possible backends, shared by the main thread and
// the worker in core.ts.
import { blockDevice } from "../../src/machine/virtio/block.ts";
import { virtioDevice, type VirtioDevice } from "../../src/machine/virtio/device.ts";
import { entropyDevice } from "../../src/machine/virtio/entropy.ts";
import { memoryStorage } from "../../src/machine/disk.ts";

const DISK = 64 * 2 ** 20;

/** Storage that moves no bytes: what remains is the block device itself. */
export const null_storage = () => ({
  capacity: DISK,
  read: (_offset: number, target: Uint8Array) => target.byteLength,
  write: (_offset: number, data: Uint8Array) => data.byteLength,
  flush() {},
});

const devices = {
  /** Releases every chain untouched, through the public copying driver. */
  noop: () =>
    virtioDevice({
      id: 4,
      queues: 1,
      kick(_index, queue) {
        for (const chain of queue) chain.release(0);
      },
    }),
  "block-null": () => blockDevice(null_storage()),
  "block-memory": () => blockDevice(memoryStorage(new Uint8Array(DISK), { writable: true })),
  entropy: () => entropyDevice(),
} satisfies Record<string, () => VirtioDevice>;

export type DeviceName = keyof typeof devices;

export const device = (name: DeviceName): VirtioDevice => devices[name]();
