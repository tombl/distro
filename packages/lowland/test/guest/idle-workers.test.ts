import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { guestAgent } from "../../src/guest/index.ts";
import { bootMachine } from "../../src/machine/index.ts";
import { spawner } from "../../src/machine/spawn.ts";

// Every worker costs its engine megabytes, so a machine that does nothing
// should hold few: one for each CPU, and not one for each of its kernel threads.
for (const [cpus, most] of [
  [1, 12],
  [4, 26],
] as const) {
  test(`an idle machine with ${cpus} CPU(s) holds few workers`, { timeout: 30_000 }, async (t) => {
    let started = 0;
    let ended = 0;
    const spawn = spawner.spawn_worker;
    t.mock.method(spawner, "spawn_worker", ((name, handlers) => {
      started++;
      return spawn(name, {
        ...handlers,
        on_message(message) {
          if ((message as { type?: string })?.type === "worker_exit") ended++;
          return handlers.on_message(message);
        },
      });
    }) satisfies typeof spawn);
    const agent = guestAgent();
    await using machine = await bootMachine({ cpus, devices: [agent] });
    await agent.init(machine);

    // The pool shrinks once the machine has started no thread for a while.
    const deadline = performance.now() + 20_000;
    while (started - ended > most && performance.now() < deadline) await sleep(200);
    assert.ok(started - ended <= most, `${started - ended} workers`);
  });
}
