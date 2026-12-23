// SPDX-License-Identifier: MIT

// The virtio transport: what a device is, and how it reaches guest memory
// from this thread or a worker. lowland/machine publishes it. It stands apart
// so that the devices in lowland/devices do not load the machine, and with it
// the kernel, into a bundle that never boots one.

export {
  type Device,
  type InitramfsArchive,
  type VirtioContext,
  type VirtioDevice,
  type VirtioDriver,
  type VirtioTransport,
  virtioDevice,
} from "./device.ts";
export type { Virtqueue, VirtqueueBuffer, VirtqueueChain } from "./queue.ts";
export { RxQueue } from "./rx.ts";
export { type Endpoint, serveDevice, serveDeviceError, workerDevice } from "./remote.ts";
/** @internal For the machine's bus. */
export { claim_transport, type ConnectedVirtioDevice } from "./device.ts";
