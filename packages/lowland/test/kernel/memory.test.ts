// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { bootMachine } from "../../src/machine/index.ts";
import { assertPassed, probe } from "./probe.ts";

const MiB = 1024 * 1024;

test("brk moves the end of the heap", async (t) => {
  const brk = await probe(t, "brk.c");
  await using machine = await bootMachine({ cpus: 1, ...brk });
  await assertPassed(machine, brk);
});

test("kernel memory grows on demand, a few large steps at a time", async (t) => {
  const growth = await probe(t, "kernel-memory-growth.c");
  await using machine = await bootMachine({ cpus: 2, ...growth });
  const { console } = growth;
  const size = () => machine.memory.buffer.byteLength;
  const maximum = 0xffff * 0x10000;
  const initial = size();
  assert.ok(initial < 16 * MiB, `memory started at ${initial} bytes`);

  await console.line("::kernel-memory::ready");
  const ready = size();
  assert.ok(ready < maximum, "memory jumped to its maximum");
  console.type("\n");

  // The guest writes 64 MiB in 1 MiB steps. Growing to exactly the pages in
  // use would grow in nearly every step.
  let previous = ready;
  let steps = 0;
  for (let i = 0; i < 64; i++) {
    await console.line("::kernel-memory::step");
    const current = size();
    if (current > previous) steps++;
    previous = current;
    console.type("\n");
  }
  await console.line("::kernel-memory::sequential");
  assert.ok(steps <= 8, `memory grew in ${steps} of 64 steps`);
  // It may not have grown yet, if an earlier step left enough room.
  const sequential = size();
  assert.ok(sequential >= ready, `memory shrank from ${ready} to ${sequential} bytes`);
  assert.ok(sequential < maximum, "memory jumped to its maximum");
  console.type("\n");

  // Two threads write another 64 MiB each.
  await assertPassed(machine, growth);
  const concurrent = size();
  assert.ok(concurrent > ready, `memory stayed at ${ready} bytes`);
  assert.ok(concurrent < maximum, "memory jumped to its maximum");
});
