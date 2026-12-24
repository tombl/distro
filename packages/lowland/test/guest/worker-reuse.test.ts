// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { guestAgent } from "../../src/guest/index.ts";
import { bootMachine } from "../../src/machine/index.ts";
import { spawner } from "../../src/machine/spawn.ts";
import { mountRoot, rootDevice } from "./system.ts";

// A worker keeps a small memory for its next thread, but not one of 48 MiB.
// Once the workers hold too many of those, each has to free its own, or the
// page turns workers away and starts new ones for the next programs.
test("programs with large memories reuse their workers", { timeout: 60_000 }, async (t) => {
  let started = 0;
  const spawn = spawner.spawn_worker;
  t.mock.method(spawner, "spawn_worker", ((...args) => {
    started++;
    return spawn(...args);
  }) satisfies typeof spawn);
  const agent = guestAgent();
  await using machine = await bootMachine({ cpus: 2, devices: [rootDevice(), agent] });
  const guest = await agent.init(machine);
  await mountRoot(guest);
  const run = async (count: number) => {
    const { status } = await guest.run([
      "sh",
      "-c",
      `for i in $(seq ${count}); do dd if=/dev/zero of=/dev/null bs=48M count=1 2>/dev/null; done`,
    ]);
    assert.ok(status.success);
  };
  // The pool fills up.
  await run(3);
  started = 0;
  await run(100);
  assert.ok(started <= 4, `${started} new workers for 100 programs`);
});
