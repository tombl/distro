// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { vsockDevice } from "../../src/devices/index.ts";
import { bootMachine } from "../../src/machine/index.ts";
import { assertPassed, probe } from "./probe.ts";

test("pseudoterminals carry data and become controlling terminals", async (t) => {
  const pty = await probe(t, "pty.c");
  await using machine = await bootMachine({ cpus: 1, ...pty });
  await assertPassed(machine, pty);
});

test("the console is a controlling terminal with job control", async (t) => {
  const job_control = await probe(t, "clone-job-control.c");
  await using machine = await bootMachine({ cpus: 1, ...job_control });
  await assertPassed(machine, job_control);
  // The probe falls back to SIGSTOP, and only reports what the kernel did.
  assert.match(job_control.console.text, /SIGTSTP stopped child; WUNTRACED reported it/);
  assert.match(job_control.console.text, /SIGCONT resumed child; WCONTINUED reported it/);
});

test("guest connections to the host over vsock", async (t) => {
  const vsock_probe = await probe(t, "vsock.c");
  const vsock = vsockDevice();
  // Zero bytes means the guest half-closed: finish the echo, then return,
  // which closes the connection.
  vsock.listen(7, async (connection) => {
    for (;;) {
      const chunk = await connection.read();
      if (chunk.byteLength === 0) return;
      await connection.write(chunk);
    }
  });
  await using machine = await bootMachine({
    cpus: 1,
    ...vsock_probe,
    devices: [...vsock_probe.devices, vsock],
  });
  await assertPassed(machine, vsock_probe);
});
