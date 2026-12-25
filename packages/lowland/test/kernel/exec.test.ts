// SPDX-License-Identifier: MIT

import test from "node:test";
import { bootMachine } from "../../src/machine/index.ts";
import * as modules from "./modules.ts";
import { assertPassed, probe } from "./probe.ts";

test("every size of arguments and environment starts with a valid auxiliary vector", async (t) => {
  const auxv = await probe(t, "auxv");
  await using machine = await bootMachine({ cpus: 1, ...auxv });
  await assertPassed(machine, auxv);
});

test("arguments that do not fit fail with E2BIG", async (t) => {
  const exec_args = await probe(t, "exec-args");
  await using machine = await bootMachine({ cpus: 1, ...exec_args });
  await assertPassed(machine, exec_args);
});

test("a 65 MiB executable runs", async (t) => {
  const large_executable = await probe(t, "large-executable");
  await using machine = await bootMachine({ cpus: 1, ...large_executable });
  await assertPassed(machine, large_executable);
});

test("a signal handler can exec, over and over", async (t) => {
  const signal_exec = await probe(t, "signal-exec");
  await using machine = await bootMachine({ cpus: 1, ...signal_exec });
  await assertPassed(machine, signal_exec);
});

test("posix_spawn works while another thread grows the memory", async (t) => {
  const posix_spawn_stress = await probe(t, "posix-spawn-stress");
  await using machine = await bootMachine({ cpus: 1, ...posix_spawn_stress });
  await assertPassed(machine, posix_spawn_stress);
});

test("exec rejects an executable that defines its own memory", async (t) => {
  const memory_abi = await probe(t, "memory-abi", {
    files: { "/bin/module-defined-memory": modules.module_defined_memory },
  });
  await using machine = await bootMachine({ cpus: 1, ...memory_abi });
  await assertPassed(machine, memory_abi);
});

test("a cloned copy execs in place, and survives an exec that fails", async (t) => {
  const copy_exec = await probe(t, "copy-exec", {
    files: {
      "/bin/data-past-memory": modules.data_past_memory,
      "/bin/start-trap-large": modules.start_trap_large,
    },
  });
  await using machine = await bootMachine({ cpus: 1, ...copy_exec });
  await assertPassed(machine, copy_exec);
});

for (const cpus of [1, 2]) {
  test(`vfork children exec without disturbing the parent on ${cpus} CPU${cpus > 1 ? "s" : ""}`, async (t) => {
    const vfork_exec = await probe(t, "vfork-exec", {
      files: {
        "/bin/data-past-memory": modules.data_past_memory,
        "/bin/start-syscall": modules.start_syscall,
        "/bin/start-trap": modules.start_trap,
      },
    });
    await using machine = await bootMachine({ cpus, ...vfork_exec });
    await assertPassed(machine, vfork_exec);
  });
}

test("C++ exceptions unwind, and spawned children inherit descriptors", async (t) => {
  const cxx_exceptions = await probe(t, "cxx-exceptions");
  await using machine = await bootMachine({ cpus: 1, ...cxx_exceptions });
  await assertPassed(machine, cxx_exceptions);
});

test("C cleanup handlers run in code built with exceptions", async (t) => {
  const c_cleanup = await probe(t, "c-cleanup");
  await using machine = await bootMachine({ cpus: 1, ...c_cleanup });
  await assertPassed(machine, c_cleanup);
});

test("a program that starts others can always be stopped", async (t) => {
  const spawn_stop = await probe(t, "spawn-stop");
  await using machine = await bootMachine({ cpus: 2, ...spawn_stop });
  await assertPassed(machine, spawn_stop);
});
