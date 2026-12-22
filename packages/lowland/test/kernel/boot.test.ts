// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { file, select, tree } from "../../src/build/index.ts";
import { bootMachine } from "../../src/machine/index.ts";
import { assertPassed, Console, pack, probe, programs } from "./probe.ts";

test("the kernel runs /init and powers off", async (t) => {
  const initramfs = await pack(tree({ "/init": select(programs, "/bring-up") }));
  const console = new Console();
  // A kernel that fails before it finds its console still prints here.
  let log = "";
  const decoder = new TextDecoder();
  const bootConsole = new WritableStream<Uint8Array>({
    write: (chunk) => void (log += decoder.decode(chunk, { stream: true })),
  });
  await using machine = await bootMachine({
    cpus: 1,
    bootConsole,
    initramfs: [initramfs],
    devices: [console.device],
    signal: AbortSignal.any([t.signal, AbortSignal.timeout(30_000)]),
  });
  assert.deepEqual(await machine.exited, { reason: "poweroff" }, log);
  assert.match(console.text, /^userspace is up$/m);
});

test("a probe passes when it exits with status 0", async (t) => {
  const outcome = await probe(t, "outcome");
  await using machine = await bootMachine({
    cpus: 1,
    ...outcome,
    args: [...outcome.args, "OUTCOME=pass"],
  });
  await assertPassed(machine, outcome);
});

const failures = {
  status: "the probe exited with status 3",
  signal: "the probe was killed by signal 9",
  panic: "the kernel panicked",
  poweroff: "the machine ended (poweroff) without a result",
};

for (const [name, reason] of Object.entries(failures)) {
  test(`a probe fails when ${reason.replace("probe", "program")}`, async (t) => {
    const outcome = await probe(t, "outcome");
    await using machine = await bootMachine({
      cpus: 1,
      ...outcome,
      args: [...outcome.args, `OUTCOME=${name}`],
    });
    await assert.rejects(assertPassed(machine, outcome), (error: Error) => {
      assert.equal(error.message.split("\n")[0], reason);
      assert.match(error.message, /the last words/);
      return true;
    });
  });
}

test("a probe fails when it runs out of time", async (t) => {
  const outcome = await probe(t, "outcome");
  const deadline = new AbortController();
  await using machine = await bootMachine({
    cpus: 1,
    ...outcome,
    args: [...outcome.args, "OUTCOME=hang"],
    signal: AbortSignal.any([outcome.signal, deadline.signal]),
  });
  await outcome.console.line("ready");
  deadline.abort();
  await assert.rejects(assertPassed(machine, outcome), {
    message: /^the machine was stopped before the probe finished\n/,
  });
});

test("the kernel unpacks an initramfs larger than its read buffer", async (t) => {
  const payload = new Uint8Array(3 * 1024 * 1024);
  const encoder = new TextEncoder();
  payload.set(encoder.encode("start-of-payload"), 0);
  payload.set(encoder.encode("middle-of-payload"), payload.length / 2);
  payload.set(encoder.encode("end-of-payload"), payload.length - 16);
  const initcpio = await probe(t, "initcpio", { files: { "/payload": file(payload) } });
  await using machine = await bootMachine({ cpus: 1, ...initcpio });
  await assertPassed(machine, initcpio);
});
