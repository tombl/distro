// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { file, select, tree } from "../../src/build/index.ts";
import { consoleDevice } from "../../src/devices/index.ts";
import { bootMachine, MachinePanicError } from "../../src/machine/index.ts";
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

test("a kernel from another version is named as the problem", async (t) => {
  const kernel = await readFile(new URL("../../assets/vmlinux.wasm", import.meta.url));
  const at = kernel.indexOf("exec_cached");
  assert.notEqual(at, -1);
  kernel.write("exec_kached", at);
  const directory = await mkdtemp(join(tmpdir(), "lowland-kernel-"));
  t.after(() => rm(directory, { recursive: true }));
  await writeFile(join(directory, "vmlinux.wasm"), kernel);
  await assert.rejects(
    bootMachine({ cpus: 1, kernel: pathToFileURL(join(directory, "vmlinux.wasm")) }),
    /another version of lowland: it imports user\.exec_kached.*pnpm artifacts/,
  );
});

test("the guest reads console input that was queued and closed before it booted", async (t) => {
  const outcome = await probe(t, "outcome");
  const input = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("queued before boot\n"));
      controller.close();
    },
  });
  let output = "";
  const decoder = new TextDecoder();
  const console = consoleDevice(
    input,
    new WritableStream({
      write: (chunk) => void (output += decoder.decode(chunk, { stream: true })),
    }),
  );
  await using machine = await bootMachine({
    cpus: 1,
    ...outcome,
    devices: [console],
    args: [...outcome.args, "OUTCOME=input"],
  });
  assert.deepEqual(await machine.exited, { reason: "poweroff" }, output);
  assert.match(output, /read: queued before boot/);
});

const panics = {
  "PID 1 exits": { cpus: 1, args: ["PANIC=exit"], log: /Attempted to kill init!/ },
  "every CPU is busy": { cpus: 4, args: ["PANIC=busy"], log: /sysrq triggered crash/ },
  // The kernel would restart five seconds later. The host stops it at once.
  "panic= asks for a delay": {
    cpus: 1,
    args: ["PANIC=trigger", "panic=5"],
    log: /sysrq triggered crash/,
  },
};

for (const [name, { cpus, args, log }] of Object.entries(panics)) {
  test(`a panic stops the machine when ${name}`, async (t) => {
    const initramfs = await pack(tree({ "/init": select(programs, "/panic"), "/proc": tree({}) }));
    const console = new Console();
    await using machine = await bootMachine({
      cpus,
      args,
      initramfs: [initramfs],
      devices: [console.device],
      signal: AbortSignal.any([t.signal, AbortSignal.timeout(30_000)]),
    });
    await console.line("panicking");
    const started = performance.now();
    const exit = await machine.exited;
    const took = performance.now() - started;
    assert.ok(exit.reason === "crash" && exit.error instanceof MachinePanicError, console.text);
    assert.match(console.text, /Kernel panic - not syncing/);
    assert.match(console.text, log);
    assert.ok(took < 4_000, `the machine stopped ${took} ms after the panic`);
  });
}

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
