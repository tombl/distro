// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { blockDevice, memoryStorage } from "../../src/devices/index.ts";
import { guestAgent } from "../../src/guest/index.ts";
import { bootMachine } from "../../src/machine/index.ts";
import { ext4_rootfs } from "./assets.ts";
import { mountRoot, rootDevice } from "./system.ts";

// Makes no system calls, so it never sees a signal or an interrupt by itself.
const LOOP = ["awk", "BEGIN { while (1) i++ }"];

async function boot(cpus: number) {
  const agent = guestAgent();
  const machine = await bootMachine({ cpus, devices: [rootDevice(), agent] });
  const guest = await agent.init(machine);
  await mountRoot(guest);
  return { machine, guest };
}

test("kill -9 ends a loop, and frees its CPU", { timeout: 60_000 }, async () => {
  const { machine, guest } = await boot(2);
  await using _ = machine;
  // One loop at a time leaves a CPU for the shell. Ten would need ten.
  const script = `for i in 1 2 3 4 5 6 7 8 9 10; do
    ${LOOP[0]} '${LOOP[1]}' & sleep 0.1; kill -9 $!; wait $!; echo $?
  done`;
  const { stdout } = await guest.run(["sh", "-c", script]);
  assert.equal(new TextDecoder().decode(stdout), "137\n".repeat(10));
});

test("a guest shuts down while a program loops", { timeout: 60_000 }, async () => {
  const { machine, guest } = await boot(2);
  await using _ = machine;
  const program = await guest.spawn(LOOP);
  void program.status.catch(() => {});
  await new Promise((resolve) => setTimeout(resolve, 500));
  const start = performance.now();
  assert.deepEqual(await guest.shutdown({ timeoutMs: 20_000 }), { reason: "poweroff" });
  const took = performance.now() - start;
  assert.ok(took < 5000, `the shutdown took ${took} ms`);
});

/** Boots from a disk that keeps what the guest writes. */
async function boot_from(disk: Uint8Array) {
  const agent = guestAgent();
  const root = blockDevice(memoryStorage(disk, { writable: true }), { serial: "root" });
  const machine = await bootMachine({ cpus: 2, devices: [root, agent] });
  const guest = await agent.init(machine);
  await guest.fs.mkdir("/system");
  await guest.mount("/dev/disk/by-id/virtio-root", "/system", { type: "ext4" });
  await guest.enterRoot("/system");
  return { machine, guest };
}

test("files reach the disk while a program loops", { timeout: 60_000 }, async () => {
  const disk = new Uint8Array(ext4_rootfs);
  {
    const { machine, guest } = await boot_from(disk);
    await using _ = machine;
    await guest.fs.writeTextFile("/before", "kept\n");
    // Each CPU has buffers of its own, which a sync has it write or drop.
    for (const cpu of ["1", "2"]) {
      await guest.run(["taskset", cpu, "sh", "-c", `cat /bin/busybox > /on-cpu${cpu}`]);
    }
    for (const cpu of ["1", "2"]) {
      const program = await guest.spawn(["taskset", cpu, ...LOOP]);
      void program.status.catch(() => {});
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
    const { status } = await guest.run(["sh", "-c", "sync; echo 3 > /proc/sys/vm/drop_caches"]);
    assert.equal(status.success, true);
    await guest.fs.writeTextFile("/after", "kept too\n");
    assert.deepEqual(await guest.shutdown({ timeoutMs: 20_000 }), { reason: "poweroff" });
  }
  const { machine, guest } = await boot_from(disk);
  await using _ = machine;
  assert.equal(await guest.fs.readTextFile("/before"), "kept\n");
  assert.equal(await guest.fs.readTextFile("/after"), "kept too\n");
});
