// SPDX-License-Identifier: MIT

import test from "node:test";
import { bootMachine } from "../../src/machine/index.ts";
import { assertPassed, probe } from "./probe.ts";

test("threads run and join with their own thread-local storage", async (t) => {
  const threads = await probe(t, "threads");
  await using machine = await bootMachine({ cpus: 1, ...threads });
  await assertPassed(machine, threads);
});

test("each thread has its own thread pointer", async (t) => {
  const thread_local = await probe(t, "thread-local");
  await using machine = await bootMachine({ cpus: 1, ...thread_local });
  await assertPassed(machine, thread_local);
});

test("thread-local variables start initialized", async (t) => {
  const tls = await probe(t, "tls");
  await using machine = await bootMachine({ cpus: 1, ...tls });
  await assertPassed(machine, tls);
});

test("threads work in a program without thread-local storage", async (t) => {
  const pthread_no_tls = await probe(t, "pthread-no-tls");
  await using machine = await bootMachine({ cpus: 1, ...pthread_no_tls });
  await assertPassed(machine, pthread_no_tls);
});

test("the main thread's stack is the linker's", async (t) => {
  const pthread_getattr_main = await probe(t, "pthread-getattr-main");
  await using machine = await bootMachine({ cpus: 1, ...pthread_getattr_main });
  await assertPassed(machine, pthread_getattr_main);
});

test("a cancelled thread stops at its next read", async (t) => {
  const cancellation = await probe(t, "cancellation");
  await using machine = await bootMachine({ cpus: 1, ...cancellation });
  await assertPassed(machine, cancellation);
});

test("a blocked thread can be cancelled", async (t) => {
  const cancel_blocked = await probe(t, "cancel-blocked");
  await using machine = await bootMachine({ cpus: 2, ...cancel_blocked });
  await assertPassed(machine, cancel_blocked);
});

test("futexes compare, wait and wake", async (t) => {
  const futex = await probe(t, "futex");
  await using machine = await bootMachine({ cpus: 1, ...futex });
  await assertPassed(machine, futex);
});

test("futex waiters belong to one address space", async (t) => {
  const futex_mm = await probe(t, "futex-mm");
  await using machine = await bootMachine({ cpus: 1, ...futex_mm });
  await assertPassed(machine, futex_mm);
});

test("threads that keep yielding share two CPUs", async (t) => {
  const scheduler_handoff = await probe(t, "scheduler-handoff");
  await using machine = await bootMachine({ cpus: 2, ...scheduler_handoff });
  await assertPassed(machine, scheduler_handoff);
});

test("a trap in any thread ends the whole process with SIGSEGV", async (t) => {
  const thread_trap = await probe(t, "thread-trap");
  await using machine = await bootMachine({ cpus: 1, ...thread_trap });
  await assertPassed(machine, thread_trap);
});

test("memory grows while threads that share it end", async (t) => {
  const grow = await probe(t, "grow-while-threads-end");
  await using machine = await bootMachine({ cpus: 4, ...grow });
  await assertPassed(machine, grow);
});
