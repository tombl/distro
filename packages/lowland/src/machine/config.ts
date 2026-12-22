// SPDX-License-Identifier: MIT

import { exec_cache_args } from "./exec-cache.ts";
import type { BootMachineOptions } from "./index.ts";
import type { InitramfsArchive } from "./virtio/device.ts";

/** The largest initramfs a machine accepts: 1 GiB, a quarter of wasm32 memory. */
const MAX_INITRAMFS = 2 ** 30;

// newc archives may be separated by NUL padding in 4-byte units, which the
// kernel skips between members. Each archive starts on such a boundary.
function concatenate_archives(archives: readonly ArrayBufferView[]): Uint8Array {
  // Plain arithmetic: bitwise operators would wrap past 2 GiB.
  const align = (size: number) => Math.ceil(size / 4) * 4;
  const total = archives.reduce((size, archive) => align(size) + archive.byteLength, 0);
  // The kernel's size query returns an i32, and the initrd must fit in the
  // wasm32 machine's memory beside the kernel.
  if (total > MAX_INITRAMFS) {
    throw new RangeError(
      `initramfs archives total ${total} bytes, more than the ${MAX_INITRAMFS}-byte limit`,
    );
  }
  const initramfs = new Uint8Array(total);
  let offset = 0;
  for (const archive of archives) {
    offset = align(offset);
    initramfs.set(new Uint8Array(archive.buffer, archive.byteOffset, archive.byteLength), offset);
    offset += archive.byteLength;
  }
  return initramfs;
}

/** Snapshot contributions before waiting for any individual archive. */
export function boot_inputs(options: BootMachineOptions) {
  const args = ["console=hvc0", ...exec_cache_args(options.runtime?.execCache)];
  const archives: InitramfsArchive[] = [];
  for (const device of options.devices ?? []) {
    if (device.args) args.push(...device.args);
    if (device.initramfs) archives.push(...device.initramfs);
  }
  if (options.args) args.push(...options.args);
  if (options.initramfs) archives.push(...options.initramfs);
  return { args: args.join(" "), initramfs: Promise.all(archives).then(concatenate_archives) };
}
