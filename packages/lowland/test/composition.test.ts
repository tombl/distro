// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { bootMachine, guestAgent, vsockDevice, blockDevice, MountFlags } from "../src/index.ts";
import { rootImage } from "../src/image/index.ts";

test("the application and agent share one vsock and choose when to enter the system", async () => {
  const vsock = vsockDevice();
  const agent = guestAgent(vsock);
  assert.equal(agent.vsock, vsock);
  assert.equal(agent.virtio, vsock.virtio);
  await using machine = await bootMachine({
    cpus: 1,
    devices: [agent, blockDevice(await rootImage(), { serial: "system" })],
  });
  const guest = await agent.init(machine);
  await assert.rejects(agent.connect(machine), /already active/);
  await guest.fs.mkdir("/system");
  await guest.mount("/dev/disk/by-id/virtio-system", "/system", {
    type: "erofs",
    flags: MountFlags.RDONLY,
  });
  await guest.enterRoot("/system");
  const { run } = guest;
  const result = await run(["uname", "-s"]);
  assert.ok(result.status.success);
  assert.equal(await new Response(result.stdout).text(), "Linux\n");
  assert.deepEqual(await guest.shutdown(), { reason: "poweroff" });
});

test("connecting leaves the initramfs untouched and an old session stays disconnected", async () => {
  const agent = guestAgent();
  await using machine = await bootMachine({ cpus: 1, devices: [agent] });
  const first = await agent.connect(machine);
  await assert.rejects(first.fs.stat("/proc/self"));
  first.disconnect();
  const next = await agent.init(machine);
  await next.fs.stat("/proc/self");
  await assert.rejects(first.shutdown());
  await assert.rejects(first.fs.stat("/proc/self"));
  await next.shutdown();
});
