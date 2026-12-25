// SPDX-License-Identifier: MIT

export { bootMachine, type BootMachineOptions, type Machine, MachinePanicError } from "./boot.ts";
export { bootConsole } from "./plugin.ts";
export { blockDevice, type BlockStorage } from "../devices/block.ts";
export {
  type Endpoint,
  RxQueue,
  serveDevice,
  serveDeviceError,
  type VirtioContext,
  type VirtioDevice,
  type VirtioDevice as Device,
  virtioDevice,
  type VirtioDriver,
  type VirtioTransport,
  type Virtqueue,
  type VirtqueueBuffer,
  type VirtqueueChain,
  workerDevice,
} from "../virtio/index.ts";
export { type ConsoleDevice, consoleDevice } from "../devices/console.ts";
export {
  type DisplaySink,
  type GpuDevice,
  gpuDevice,
  type GpuDeviceOptions,
  type GpuRenderer,
  type GuestBuffer,
  type Picture,
} from "../devices/gpu.ts";
export {
  type EvdevEvent,
  type InputDevice,
  type InputDevices,
  inputDevices,
} from "../devices/input.ts";
export { entropyDevice } from "../devices/entropy.ts";
export {
  type FS,
  type FSAttributes,
  type FSCreateContext,
  type FSDirectoryEntry,
  type FSDeviceOptions,
  FSError,
  type FSErrorCode,
  type FSSetAttributes,
  type FSStat,
  type FSTimestamp,
  fileSystemDevice,
} from "../devices/fs.ts";
export {
  type EthernetDevice,
  ethernetDevice,
  type EthernetDeviceOptions,
  type EthernetNetwork,
  ethernetNetwork,
  type EthernetPort,
  type MacAddress,
} from "../devices/net.ts";
export {
  type VsockConnection,
  type VsockDevice,
  vsockDevice,
  type VsockListener,
} from "../devices/vsock.ts";
