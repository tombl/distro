// SPDX-License-Identifier: MIT
// The disks that the page boots, one for each name it asks for. See
// packages/lowland/test/disks.ts.
import { host, merge, select, tree } from "lowland/build";
import { lib } from "lowland/pkgs";
import { compile } from "lowland/test";

export { boot_initramfs, rootfs } from "lowland/test";

// CUTOVER: goes when the kernel, the guest agent and their tests build from recipes, and these files move beside them.
const distro = new URL("../../../distro/", import.meta.url);

const programs = compile(
  merge(
    host(new URL("by-name/basic-init/tests/", distro)),
    tree({ "/vm-test-init.c": host(new URL("build-support/vm-test/test-init.c", distro)) }),
  ),
  [
    "grow-while-threads-end",
    "posix-spawn-stress",
    "remote-memory",
    "scheduler-handoff",
    "vm-test-init",
  ],
);

/** A disk with a test as its only program, which vm-test-init starts. */
const scenario = (name: string) =>
  lib.erofs(
    tree({
      "/init": select(programs, `/${name}`),
      "/vm-test-init": select(programs, "/vm-test-init"),
      "/dev": tree({}),
      "/proc": tree({}),
      "/run": tree({}),
      "/sys": tree({}),
      "/tmp": tree({}),
    }),
  );

export const grow_while_threads_end = scenario("grow-while-threads-end");
export const posix_spawn_stress = scenario("posix-spawn-stress");
export const remote_memory = scenario("remote-memory");
export const scheduler_handoff = scenario("scheduler-handoff");
