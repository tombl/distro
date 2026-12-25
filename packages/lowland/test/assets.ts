import { readFile } from "node:fs/promises";
import { blockDevice } from "../src/machine/index.ts";
import { testAsset } from "../../../scripts/test-assets.ts";

async function asset(name: string) {
  return readFile(await testAsset(name));
}

export const rootfs = await asset("rootfs.erofs");
export const ext4_rootfs = await asset("rootfs.ext4");

export function root_device() {
  return blockDevice({
    capacity: rootfs.byteLength,
    read(offset, target) {
      const source = rootfs.subarray(offset, offset + target.byteLength);
      target.set(source);
      return source.byteLength;
    },
  });
}

export function ext4_root_device(disk = new Uint8Array(ext4_rootfs)) {
  return blockDevice({
    capacity: disk.byteLength,
    read(offset, target) {
      const source = disk.subarray(offset, offset + target.byteLength);
      target.set(source);
      return source.byteLength;
    },
    write(offset, data) {
      disk.set(data, offset);
      return data.byteLength;
    },
    flush() {},
  });
}

/** A static guest executable that exercises the guest-side network stack. */
export const network_test = await asset("network-test");

/** A static guest executable whose entrypoint executes Wasm `unreachable`. */
export const user_trap = await asset("user-trap");

/** A static guest executable that checks what the kernel says about its memory. */
export const memory_accounting = await asset("memory-accounting");

/** A static guest executable that compares raw getdents64 and held-directory inode numbers. */
export const getdents_inode = await asset("getdents-inode");

/** A static guest executable that checks what files on tmpfs, and on disks, can do. */
export const tmpfs = await asset("tmpfs");

const lifecycle_rootfs = await asset("lifecycle.erofs");

export const lifecycle_assets = {
  initramfs: await asset("boot.cpio"),
  root: () =>
    blockDevice({
      capacity: lifecycle_rootfs.byteLength,
      read(offset, target) {
        const source = lifecycle_rootfs.subarray(offset, offset + target.byteLength);
        target.set(source);
        return source.byteLength;
      },
    }),
};
