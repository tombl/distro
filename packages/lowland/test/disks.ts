// SPDX-License-Identifier: MIT

// The disks and programs that this package's tests boot and run. CI builds
// every artifact that a disks.ts beside a package's tests exports, once, so
// that no test has to.

import { readFileSync } from "node:fs";
import { type Artifact, exec, file, host, merge, select, tree } from "../src/build/index.ts";
import { busybox, lib } from "../src/pkgs/index.ts";

export const init_script = (url: URL) =>
  tree({ "/init": file(readFileSync(url), { mode: 0o755 }) });

/** Compiles C files in `source`, each to a program at /NAME. */
export const compile = (source: Artifact, names: readonly string[]) =>
  exec({
    label: "test programs",
    root: tree({ "/": lib.seed, "/src": source }),
    env: lib.BUILD_ENV,
    cwd: "/src",
    argv: [
      "sh",
      "-ec",
      `mkdir /out
for name; do
  cc -Wall -Wextra -Werror -Wno-unused-function -Wl,--fatal-warnings -o "/out/$name" "$name.c"
done`,
      "sh",
      ...names,
    ],
  });

export const DISK_SIZE = 64 * 1024 ** 2;

/** A small system without an init. */
export const system = merge(
  lib.apk.install([busybox()]),
  tree({ "/etc/resolv.conf": file("nameserver 192.0.2.1\n") }),
);
export const rootfs = lib.erofs(system);
export const ext4_rootfs = lib.ext4(system, { size: DISK_SIZE });

/** Mounts the first disk and starts its init. */
export const boot_initramfs = lib.cpio(
  merge(
    system,
    init_script(new URL("../../../distro/build-support/vm-test/boot-init.sh", import.meta.url)),
  ),
);

/** A system that ends in the way that the kernel's command line names. */
export const lifecycle_system = merge(
  system,
  init_script(new URL("fixtures/lifecycle-init.sh", import.meta.url)),
);
export const lifecycle_rootfs = lib.erofs(lifecycle_system);

const programs = compile(host(new URL("fixtures/", import.meta.url)), [
  "getdents-inode",
  "memory-accounting",
  "nameless-mount",
  "network-test",
  "tmpfs",
  "user-trap",
]);
/** Compares inode numbers from raw getdents64 with those of held directories. */
export const getdents_inode = select(programs, "/getdents-inode");
/** Checks what the kernel says about its memory. */
export const memory_accounting = select(programs, "/memory-accounting");
/** Unmounts file systems that were mounted without a source. */
export const nameless_mount = select(programs, "/nameless-mount");
/** Exercises the guest's side of the network stack. */
export const network_test = select(programs, "/network-test");
/** Checks what files on tmpfs, and on disks, can do. */
export const tmpfs = select(programs, "/tmpfs");
/** Executes Wasm's `unreachable` as soon as it starts. */
export const user_trap = select(programs, "/user-trap");
/** Standard test suites, and the system they run in. */
export { conformance } from "./conformance/suites.ts";
