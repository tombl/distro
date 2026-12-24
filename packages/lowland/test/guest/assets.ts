import { readFile } from "node:fs/promises";
import { exec, host, tree } from "../../src/build/index.ts";
import { blockDevice, memoryStorage } from "../../src/devices/index.ts";
import { bash as bash_package, lib } from "../../src/pkgs/index.ts";
import { build, read } from "../build.ts";
import { busybox_image, busybox_system } from "../images.ts";

const source = (path: string) => host(new URL(path, import.meta.url));

/** Every program in fixtures/, and the block and network benchmark. */
const programs = exec({
  label: "guest test programs",
  root: tree({
    "/": lib.seed,
    "/src": source("fixtures"),
    "/src/virtio-bench.c": source("../../bench/virtio/guest.c"),
  }),
  env: lib.BUILD_ENV,
  cwd: "/src",
  argv: [
    "sh",
    "-ec",
    `mkdir /out
for source in *.c; do
  cc -O2 -Wall -Wextra -Werror -Wl,--fatal-warnings -o "/out/\${source%.c}" "$source"
done`,
  ],
});

// One build, so that everything a cold store lacks is built side by side.
const assets = await build(
  tree({
    "/bash": bash_package().output,
    "/boot.cpio": lib.cpio(tree({ "/": busybox_system, "/init": source("fixtures/boot-init.sh") })),
    "/lifecycle.erofs": lib.erofs(
      tree({ "/": busybox_system, "/init": source("fixtures/lifecycle-init.sh") }),
    ),
    "/programs": programs,
    "/rootfs.erofs": busybox_image,
    "/rootfs.ext4": lib.ext4(busybox_system, { size: 64 * 1024 ** 2 }),
  }),
);
const program = (name: string) => read(assets, `/programs/${name}`);

/** The package's own agent initramfs. */
export const agent_initramfs = await readFile(new URL("../../assets/agent.cpio", import.meta.url));

/** BusyBox alone. */
export const rootfs = await read(assets, "/rootfs.erofs");

/** The same system on a disk the guest can write to. */
export const ext4_rootfs = await read(assets, "/rootfs.ext4");

/** Bash, which the test root file system does not include. */
export const bash = await read(assets, "/bash/usr/bin/bash");

/** A static guest executable that exercises the guest-side network stack. */
export const network_test = await program("network-test");

/** A static guest executable whose entrypoint executes Wasm `unreachable`. */
export const user_trap = await program("user-trap");

/**
 * A static guest executable that fails unless the memory it has not written
 * yet reads as zero, then dirties it for any process that reuses it.
 */
export const memory_zero = await program("memory-zero");

/** A static guest executable that clones as soon as another task has released its memory. */
export const clone_released_memory = await program("clone-released-memory");

/** A static guest executable that checks how its CPU time is divided. */
export const cpu_time = await program("cpu-time");

/** A static guest executable that execs from clone children with changed credentials and set-id images. */
export const exec_creds = await program("exec-creds");

/** A static guest executable that rewrites a copy of itself and runs it at once. */
export const exec_rewrite = await program("exec-rewrite");

/** A static guest executable that compares raw getdents64 and held-directory inode numbers. */
export const getdents_inode = await program("getdents-inode");

/** A static guest executable that reports AT_SECURE and AT_EUID from /proc/self/auxv. */
export const secureexec = await program("secureexec");

/** A static guest executable whose threads exit as soon as they have started another. */
export const spawn_exit = await program("spawn-exit");

/** The guest half of bench/virtio. */
export const virtio_bench = await program("virtio-bench");

/** BusyBox in an initramfs, for machines that never leave theirs. */
export const busybox_initramfs = await read(assets, "/boot.cpio");

const lifecycle_rootfs = await read(assets, "/lifecycle.erofs");

export const lifecycle_assets = {
  /** The BusyBox initramfs that mounts /dev/vda and switches into it. */
  boot: () => ({ initramfs: [busybox_initramfs] }),
  /** The BusyBox system it switches into, whose /init follows `lifecycle=`. */
  root: () => blockDevice(memoryStorage(lifecycle_rootfs)),
};
