// SPDX-License-Identifier: MIT

import test from "node:test";
import { bootMachine } from "../../src/machine/index.ts";
import { assertPassed, probe } from "./probe.ts";

test("siginfo, EINTR, SA_RESTART and nested handlers follow Linux", async (t) => {
  const signal_correctness = await probe(t, "signal-correctness");
  await using machine = await bootMachine({ cpus: 1, ...signal_correctness });
  await assertPassed(machine, signal_correctness);
});

test("sigsuspend, ppoll and pselect restore the caller's mask", async (t) => {
  const signal_temporary_mask = await probe(t, "signal-temporary-mask");
  await using machine = await bootMachine({ cpus: 1, ...signal_temporary_mask });
  await assertPassed(machine, signal_temporary_mask);
});

test("a signal is delivered as a syscall returns", async (t) => {
  const signal_syscall_return = await probe(t, "signal-syscall-return");
  await using machine = await bootMachine({ cpus: 1, ...signal_syscall_return });
  await assertPassed(machine, signal_syscall_return);
});

test("a signal is delivered as a syscall returns below a setjmp frame", async (t) => {
  const signal_syscall_return = await probe(t, "signal-syscall-return-sjlj");
  await using machine = await bootMachine({ cpus: 1, ...signal_syscall_return });
  await assertPassed(machine, signal_syscall_return);
});

test("a handler may leave out its parameter or return a value", async (t) => {
  const signal_handler_prototype = await probe(t, "signal-handler-prototype");
  await using machine = await bootMachine({ cpus: 1, ...signal_handler_prototype });
  await assertPassed(machine, signal_handler_prototype);
});

test("libc runs callbacks that lack a parameter or a result", async (t) => {
  const callback_prototypes = await probe(t, "callback-prototypes");
  await using machine = await bootMachine({ cpus: 2, ...callback_prototypes });
  await assertPassed(machine, callback_prototypes);
});

test("handlers that longjmp out leak no kernel stack", async (t) => {
  const signal_handler_escape = await probe(t, "signal-handler-escape");
  await using machine = await bootMachine({ cpus: 1, ...signal_handler_escape });
  await assertPassed(machine, signal_handler_escape);
});

test("longjmp returns to setjmp", async (t) => {
  const setjmp = await probe(t, "setjmp");
  await using machine = await bootMachine({ cpus: 1, ...setjmp });
  await assertPassed(machine, setjmp);
});

test("siglongjmp restores the mask sigsetjmp saved", async (t) => {
  const sigsetjmp = await probe(t, "sigsetjmp");
  await using machine = await bootMachine({ cpus: 1, ...sigsetjmp });
  await assertPassed(machine, sigsetjmp);
});

test("siglongjmp leaves a signal handler", async (t) => {
  const sigsetjmp_handler = await probe(t, "sigsetjmp-handler");
  await using machine = await bootMachine({ cpus: 1, ...sigsetjmp_handler });
  await assertPassed(machine, sigsetjmp_handler);
});

test("interval timers, alarms and POSIX timers deliver SIGALRM, and a timerfd wakes epoll", async (t) => {
  const timer = await probe(t, "timer");
  await using machine = await bootMachine({ cpus: 1, ...timer });
  await assertPassed(machine, timer);
});
