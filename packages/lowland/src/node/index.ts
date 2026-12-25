// SPDX-License-Identifier: MIT

/**
 * What only works in Node.js: sharing a directory with a guest, and keeping what
 * `lowland/build` makes on disk.
 *
 * @module
 */

export { diskScratch } from "./disk-scratch.ts";
export { type DiskStore, diskStore } from "./disk-store.ts";
export { NodeFS, type NodeFSOptions } from "./fs.ts";
