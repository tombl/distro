// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { file, tree } from "../../src/build/index.ts";
import { bootMachine } from "../../src/machine/index.ts";
import { assertPassed, compile, Console, pack, probe } from "./probe.ts";

test("the kernel runs /init and powers off", async (t) => {
  const initramfs = await pack(t, tree({ "/init": compile("bring-up.c") }));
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

const outcomes = {
  "passes when it exits with status 0": ["run_by_init()", undefined],
  "fails when it exits with another status": ["_exit(3)", /^the probe exited with status 3\n/],
  "fails when a signal kills it": ["raise(SIGKILL)", /^the probe was killed by signal 9\n/],
  "fails when the kernel panics": ["panic()", /^the kernel panicked\n/],
  "fails when the machine powers off early": [
    "reboot(RB_POWER_OFF)",
    /^the machine ended \(poweroff\) without a result\n/,
  ],
  "fails when it runs out of time": [
    "pause()",
    /^the machine was stopped before the probe finished\n/,
  ],
} as const;

for (const [name, [outcome, failure]] of Object.entries(outcomes)) {
  test(`a probe ${name}`, async (t) => {
    const outcome_probe = await probe(t, "outcome.c", {
      flags: [`-DOUTCOME=${outcome}`],
      timeout: outcome === "pause()" ? 3_000 : undefined,
    });
    await using machine = await bootMachine({ cpus: 1, ...outcome_probe });
    const result = assertPassed(machine, outcome_probe);
    if (failure) {
      await assert.rejects(result, (error: Error) => {
        assert.match(error.message, failure);
        assert.match(error.message, /the last words/);
        return true;
      });
    } else await result;
  });
}

test("the kernel unpacks an initramfs larger than its read buffer", async (t) => {
  const payload = new Uint8Array(3 * 1024 * 1024);
  const encoder = new TextEncoder();
  payload.set(encoder.encode("start-of-payload"), 0);
  payload.set(encoder.encode("middle-of-payload"), payload.length / 2);
  payload.set(encoder.encode("end-of-payload"), payload.length - 16);
  const initcpio = await probe(t, "initcpio.c", { files: { "/payload": file(payload) } });
  await using machine = await bootMachine({ cpus: 1, ...initcpio });
  await assertPassed(machine, initcpio);
});
