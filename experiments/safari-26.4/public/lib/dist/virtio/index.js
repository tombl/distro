// SPDX-License-Identifier: MIT
// The virtio transport: what a device is, and how it reaches guest memory
// from this thread or a worker. lowland/machine publishes it. It stands apart
// so that the devices in lowland/devices do not load the machine, and with it
// the kernel, into a bundle that never boots one.
export { virtioDevice, } from "./device.js";
export { RxQueue } from "./rx.js";
export { serveDevice, serveDeviceError, workerDevice } from "./remote.js";
/** @internal For the machine's bus. */
export { claim_transport } from "./device.js";
