// SPDX-License-Identifier: MIT

import test from "node:test";
import { bootMachine } from "../../src/machine/index.ts";
import { assertPassed, probe } from "./probe.ts";

// The longest probe, in a file of its own so that others run beside it.
test("named semaphores work between processes", async (t) => {
  const named_semaphore = await probe(t, "named-semaphore");
  await using machine = await bootMachine({ cpus: 2, ...named_semaphore });
  await assertPassed(machine, named_semaphore);
});
