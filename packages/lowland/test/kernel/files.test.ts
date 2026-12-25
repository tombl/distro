// SPDX-License-Identifier: MIT

import test from "node:test";
import { select } from "../../src/build/index.ts";
import { blockDevice, memoryStorage } from "../../src/devices/index.ts";
import { bootMachine } from "../../src/machine/index.ts";
import { lib } from "../../src/pkgs/index.ts";
import { assertPassed, probe } from "./probe.ts";

test("getcwd follows chdir", async (t) => {
  const cwd = await probe(t, "cwd");
  await using machine = await bootMachine({ cpus: 1, ...cwd });
  await assertPassed(machine, cwd);
});

test("eventfds count and Unix sockets carry data, credentials and descriptors", async (t) => {
  const eventfd_unix = await probe(t, "eventfd-unix");
  await using machine = await bootMachine({ cpus: 1, ...eventfd_unix });
  await assertPassed(machine, eventfd_unix);
});

test("epoll reports readiness, hangups, edges and timeouts", async (t) => {
  const epoll = await probe(t, "epoll");
  await using machine = await bootMachine({ cpus: 1, ...epoll });
  await assertPassed(machine, epoll);
});

test("ramfs allocates space and refuses the modes it lacks", async (t) => {
  const ramfs_fallocate = await probe(t, "ramfs-fallocate");
  await using machine = await bootMachine({ cpus: 1, ...ramfs_fallocate });
  await assertPassed(machine, ramfs_fallocate);
});

test("ramfs renames, exchanges and whites out directories", async (t) => {
  const ramfs_rename = await probe(t, "ramfs-rename");
  await using machine = await bootMachine({ cpus: 1, ...ramfs_rename });
  await assertPassed(machine, ramfs_rename);
});

test("ramfs grows a file with zeros", async (t) => {
  const ramfs_truncate = await probe(t, "ramfs-truncate");
  await using machine = await bootMachine({ cpus: 1, ...ramfs_truncate });
  await assertPassed(machine, ramfs_truncate);
});

test("overlayfs renames directories without copying them", async (t) => {
  const overlay_rename = await probe(t, "overlay-rename");
  await using machine = await bootMachine({ cpus: 1, ...overlay_rename });
  await assertPassed(machine, overlay_rename);
});

test("unbuffered writes reach /proc files whole", async (t) => {
  const stdio_unbuffered_proc = await probe(t, "stdio-unbuffered-proc");
  await using machine = await bootMachine({ cpus: 1, ...stdio_unbuffered_proc });
  await assertPassed(machine, stdio_unbuffered_proc);
});

test("tmpfs has file flags, leases and holes", async (t) => {
  const tmpfs = await probe(t, "tmpfs");
  await using machine = await bootMachine({ cpus: 1, ...tmpfs });
  await assertPassed(machine, tmpfs);
});

test("O_DIRECT moves data", async (t) => {
  const direct_io = await probe(t, "direct-io", {
    files: { "/bin/mkfs.ext2": select(lib.seed, "/bin/busybox") },
  });
  const disk = memoryStorage(new Uint8Array(4 * 1024 * 1024), { writable: true });
  await using machine = await bootMachine({
    cpus: 1,
    ...direct_io,
    devices: [...direct_io.devices, blockDevice(disk)],
  });
  await assertPassed(machine, direct_io);
});

test("System V semaphores and message queues work, and shared memory says it doesn't", async (t) => {
  const sysv_ipc = await probe(t, "sysv-ipc");
  await using machine = await bootMachine({ cpus: 1, ...sysv_ipc });
  await assertPassed(machine, sysv_ipc);
});
