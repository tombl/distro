// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { bootMachine } from "../../src/machine/index.ts";
import { assertPassed, probe } from "./probe.ts";

const MiB = 1024 * 1024;

test("brk moves the end of the heap", async (t) => {
  const brk = await probe(t, "brk");
  await using machine = await bootMachine({ cpus: 1, ...brk });
  await assertPassed(machine, brk);
});

test("malloc returns separate allocations", async (t) => {
  const malloc = await probe(t, "malloc");
  await using machine = await bootMachine({ cpus: 1, ...malloc });
  await assertPassed(machine, malloc);
});

test("threads allocate at once", async (t) => {
  const malloc_thread = await probe(t, "malloc-thread");
  await using machine = await bootMachine({ cpus: 1, ...malloc_thread });
  await assertPassed(machine, malloc_thread);
});

test("malloc that runs out of memory fails with ENOMEM and leaks nothing", async (t) => {
  const malloc_failure = await probe(t, "malloc-failure");
  await using machine = await bootMachine({ cpus: 1, ...malloc_failure });
  await assertPassed(machine, malloc_failure);
});

test("realloc grows a large buffer in place and keeps its contents", async (t) => {
  const realloc_large = await probe(t, "realloc-large");
  await using machine = await bootMachine({ cpus: 2, ...realloc_large });
  await assertPassed(machine, realloc_large);
});

test("user memory grows on demand and freed memory is reused", async (t) => {
  const user_memory_growth = await probe(t, "user-memory-growth");
  await using machine = await bootMachine({ cpus: 1, ...user_memory_growth });
  await assertPassed(machine, user_memory_growth);
});

test("getrusage and /proc/PID/status report the size of user memory", async (t) => {
  const memory_accounting = await probe(t, "memory-accounting");
  await using machine = await bootMachine({ cpus: 1, ...memory_accounting });
  await assertPassed(machine, memory_accounting);
});

test("cgroups, RLIMIT_DATA and strict overcommit limit user memory", async (t) => {
  const memory_limits = await probe(t, "memory-limits");
  await using machine = await bootMachine({ cpus: 1, ...memory_limits });
  await assertPassed(machine, memory_limits);
});

test("RLIMIT_AS bounds the memory of the next exec", async (t) => {
  const user_memory_rlimit = await probe(t, "user-memory-rlimit");
  await using machine = await bootMachine({ cpus: 1, ...user_memory_rlimit });
  await assertPassed(machine, user_memory_rlimit);
});

test("transfers stop at the end of user memory", async (t) => {
  const user_copy_partial = await probe(t, "user-copy-partial");
  // The writer may spin in the kernel, and the parent needs its own CPU to
  // time it out.
  await using machine = await bootMachine({ cpus: 2, ...user_copy_partial });
  await assertPassed(machine, user_copy_partial);
});

test("a process reads its own memory through /proc/self/mem", async (t) => {
  const proc_self_mem = await probe(t, "proc-self-mem");
  await using machine = await bootMachine({ cpus: 1, ...proc_self_mem });
  await assertPassed(machine, proc_self_mem);
});

test("processes read each other's memory while running and while asleep", async (t) => {
  const remote_memory = await probe(t, "remote-memory");
  await using machine = await bootMachine({ cpus: 2, ...remote_memory });
  await assertPassed(machine, remote_memory);
});

test("syscalls take 64-bit offsets and pointers above 2 GiB", async (t) => {
  const syscall_64bit_args = await probe(t, "syscall-64bit-args");
  await using machine = await bootMachine({ cpus: 1, ...syscall_64bit_args });
  await assertPassed(machine, syscall_64bit_args);
});

test("kernel memory grows on demand, a few large steps at a time", async (t) => {
  const growth = await probe(t, "kernel-memory-growth");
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
