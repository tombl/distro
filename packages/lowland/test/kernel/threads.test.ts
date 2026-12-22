// SPDX-License-Identifier: MIT

import test from "node:test";
import { bootMachine } from "../../src/machine/index.ts";
import { assertPassed, probe } from "./probe.ts";

test("threads that keep yielding share two CPUs", async (t) => {
  const handoff = await probe(t, "scheduler-handoff.c");
  await using machine = await bootMachine({ cpus: 2, ...handoff });
  await assertPassed(machine, handoff);
});
