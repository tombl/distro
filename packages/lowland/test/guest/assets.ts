import { readFile } from "node:fs/promises";
import { blockDevice, memoryStorage } from "../../src/devices/index.ts";
import { testAsset } from "../../../../scripts/test-assets.ts";

async function asset(name: string) {
  return readFile(await testAsset(name));
}

/** The package's own agent initramfs. */
export const agent_initramfs = await readFile(new URL("../../assets/agent.cpio", import.meta.url));
export const rootfs = await asset("rootfs.erofs");
export const ext4_rootfs = await asset("rootfs.ext4");

/** A static guest executable that exercises the guest-side network stack. */
export const network_test = await asset("network-test");

/** Bash, which the test root file system does not include. */
export const bash = await asset("bash");

/** A static guest executable whose entrypoint executes Wasm `unreachable`. */
export const user_trap = await asset("user-trap");

/**
 * A static guest executable that fails unless the memory it has not written
 * yet reads as zero, then dirties it for any process that reuses it.
 */
export const memory_zero = await asset("memory-zero");

/** A static guest executable that clones as soon as another task has released its memory. */
export const clone_released_memory = await asset("clone-released-memory");

/** A static guest executable that checks how its CPU time is divided. */
export const cpu_time = await asset("cpu-time");

/** A static guest executable that execs from clone children with changed credentials and set-id images. */
export const exec_creds = await asset("exec-creds");

/** A static guest executable that rewrites a copy of itself and runs it at once. */
export const exec_rewrite = await asset("exec-rewrite");

/** A static guest executable that compares raw getdents64 and held-directory inode numbers. */
export const getdents_inode = await asset("getdents-inode");

/** A static guest executable that reports AT_SECURE and AT_EUID from /proc/self/auxv. */
export const secureexec = await asset("secureexec");

const lifecycle_rootfs = await asset("lifecycle.erofs");
const boot_initramfs = await asset("boot.cpio");

/** BusyBox in an initramfs, for machines that never leave theirs. */
export const busybox_initramfs = boot_initramfs;

export const lifecycle_assets = {
  /** The busybox system /init switches into, as an EROFS image. */
  rootfs: lifecycle_rootfs,
  /** The busybox initramfs that mounts /dev/vda and switches into it. */
  boot: () => ({ initramfs: [boot_initramfs] }),
  root: () => blockDevice(memoryStorage(lifecycle_rootfs)),
};
export const spawn_exit = await asset("spawn-exit");
export const virtio_bench = await asset("virtio-bench");
