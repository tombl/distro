// SPDX-License-Identifier: MIT

/** The devices Lowland ships for its machines, and the storage behind disks. */
export {
  blockDevice,
  type BlockDevice,
  type BlockDeviceOptions,
  type BlockStorage,
} from "./block.ts";
export { blobStorage, memoryStorage, type StorageOptions } from "./storage.ts";
export { type ConsoleDevice, consoleDevice } from "./console.ts";
export { entropyDevice } from "./entropy.ts";
export {
  type FS,
  type FSAttributes,
  type FSCreateContext,
  type FSDirectoryEntry,
  type FSDeviceOptions,
  type FSSetAttributes,
  type FSStat,
  type FSTimestamp,
  fileSystemDevice,
} from "./fs.ts";
export { networkDevice, type NetworkDevice, type NetworkDeviceOptions } from "./net.ts";
export {
  type VsockConnection,
  type VsockDevice,
  vsockDevice,
  type VsockListener,
} from "./vsock.ts";
