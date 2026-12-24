// SPDX-License-Identifier: MIT

import test from "node:test";
import { bootMachine } from "../../src/machine/index.ts";
import { assertPassed, probe } from "./probe.ts";

test("SIGKILL ends programs that never enter the kernel", async (t) => {
  const kill_busy = await probe(t, "kill-busy");
  await using machine = await bootMachine({ cpus: 4, ...kill_busy });
  await assertPassed(machine, kill_busy);
  t.diagnostic(kill_busy.console.text);
});

for (const cpus of [1, 2]) {
  test(`${cpus * 2} loops leave time on ${cpus} CPUs to others`, async (t) => {
    const busy_cpu = await probe(t, "busy-cpu");
    await using machine = await bootMachine({ cpus, ...busy_cpu });
    await assertPassed(machine, busy_cpu);
    t.diagnostic(busy_cpu.console.text);
  });
}
