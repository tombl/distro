// SPDX-License-Identifier: MIT

import test from "node:test";
import { bootMachine } from "../../src/machine/index.ts";
import { assertPassed, probe } from "./probe.ts";

test("a CLONE_VM child shares its parent's memory", async (t) => {
  const clone = await probe(t, "clone");
  await using machine = await bootMachine({ cpus: 1, ...clone });
  await assertPassed(machine, clone);
});

test("clone returns only in the parent", async (t) => {
  const clone_return = await probe(t, "clone-return");
  await using machine = await bootMachine({ cpus: 1, ...clone_return });
  await assertPassed(machine, clone_return);
});

test("a child without CLONE_VM gets a copy of the memory", async (t) => {
  const clone_no_vm = await probe(t, "clone-no-vm");
  await using machine = await bootMachine({ cpus: 1, ...clone_no_vm });
  await assertPassed(machine, clone_no_vm);
});

test("a cloned copy has the parent's memory size, however large", async (t) => {
  const clone_memory_size = await probe(t, "clone-memory-size");
  await using machine = await bootMachine({ cpus: 1, ...clone_memory_size });
  await assertPassed(machine, clone_memory_size);
});

test("a cloned copy keeps the parent's memory limit", async (t) => {
  const clone_memory_limit = await probe(t, "clone-memory-limit");
  await using machine = await bootMachine({ cpus: 1, ...clone_memory_limit });
  await assertPassed(machine, clone_memory_limit);
});

test("clone3 is unsupported, and leaves the machine running", async (t) => {
  const clone3_unsupported = await probe(t, "clone3-unsupported");
  await using machine = await bootMachine({ cpus: 1, ...clone3_unsupported });
  await assertPassed(machine, clone3_unsupported);
});

test("a process with several threads cannot clone its memory", async (t) => {
  const clone_multithreaded_no_vm = await probe(t, "clone-multithreaded-no-vm");
  await using machine = await bootMachine({ cpus: 1, ...clone_multithreaded_no_vm });
  await assertPassed(machine, clone_multithreaded_no_vm);
});

test("clones nest eight deep", async (t) => {
  const clone_nested = await probe(t, "clone-nested");
  await using machine = await bootMachine({ cpus: 1, ...clone_nested });
  await assertPassed(machine, clone_nested);
});

test("reading a process's /proc files does not stop it cloning", async (t) => {
  const clone_proc_reader = await probe(t, "clone-proc-reader");
  // The reader's remote copy completes on the other CPU while the probe
  // enters clone().
  await using machine = await bootMachine({ cpus: 2, ...clone_proc_reader });
  await assertPassed(machine, clone_proc_reader);
});

test("a clone shares open files and exec closes the CLOEXEC ones", async (t) => {
  const clone_fd = await probe(t, "clone-fd");
  await using machine = await bootMachine({ cpus: 1, ...clone_fd });
  await assertPassed(machine, clone_fd);
});

test("a clone inherits signal handlers and masks, but not pending signals", async (t) => {
  const clone_signals = await probe(t, "clone-signals");
  await using machine = await bootMachine({ cpus: 1, ...clone_signals });
  await assertPassed(machine, clone_signals);
});

test("a signal handler can clone", async (t) => {
  const clone_signal_handler = await probe(t, "clone-signal-handler");
  await using machine = await bootMachine({ cpus: 1, ...clone_signal_handler });
  await assertPassed(machine, clone_signal_handler);
});

test("clone stores the child's thread ID in both processes", async (t) => {
  const clone_tid = await probe(t, "clone-tid");
  await using machine = await bootMachine({ cpus: 1, ...clone_tid });
  await assertPassed(machine, clone_tid);
});

test("a clone inherits thread-local storage", async (t) => {
  const clone_tls = await probe(t, "clone-tls");
  await using machine = await bootMachine({ cpus: 1, ...clone_tls });
  await assertPassed(machine, clone_tls);
});

test("a parent traces its child and accesses its memory", async (t) => {
  const ptrace = await probe(t, "ptrace");
  await using machine = await bootMachine({ cpus: 1, ...ptrace });
  await assertPassed(machine, ptrace);
});
