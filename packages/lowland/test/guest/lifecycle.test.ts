// SPDX-License-Identifier: MIT

// These guests run their own /init, without an agent.
import assert from "node:assert/strict";
import test from "node:test";
import {
  bootMachine,
  MachinePanicError,
  serveDevice,
  type VirtioDevice,
  workerDevice,
} from "../../src/machine/index.ts";
import { consoleDevice, entropyDevice } from "../../src/devices/index.ts";
import { lifecycle_assets } from "./assets.ts";

async function run_machine(mode: string, root: VirtioDevice = lifecycle_assets.root()) {
  let text = "";
  const decoder = new TextDecoder();
  const output = () =>
    new WritableStream<Uint8Array>({
      write(chunk) {
        text += decoder.decode(chunk, { stream: true });
      },
    });
  await using machine = await bootMachine({
    args: [`lifecycle=${mode}`],
    cpus: 2,
    bootConsole: output(),
    devices: [lifecycle_assets.boot(), root, consoleDevice(null, output()), entropyDevice()],
    signal: AbortSignal.timeout(20000),
  });
  const exit = await machine.exited;
  return { exit, text };
}

test("guest poweroff ends one execution", async () => {
  const { exit, text } = await run_machine("poweroff");
  assert.deepEqual(exit, { reason: "poweroff" });
  assert.match(text, /lifecycle: powering off/);
});

test("a guest panic preserves its diagnostics", async () => {
  const { exit, text } = await run_machine("panic");
  assert.ok(exit.reason === "crash" && exit.error instanceof MachinePanicError);
  assert.match(text, /Kernel panic - not syncing/);
});

test("the host decides what to boot after a reboot with a remote disk", async () => {
  const channel = new MessageChannel();
  try {
    const disk = lifecycle_assets.root();
    serveDevice(channel.port2, disk);
    const root = await workerDevice(channel.port1);
    const { exit, text } = await run_machine("reboot", root);
    assert.deepEqual(exit, { reason: "reboot" });
    assert.match(text, /lifecycle: rebooting/);
    assert.equal(text.match(/Linux version/g)?.length, 1);
    await disk.virtio.closed;
    assert.deepEqual((await run_machine("poweroff")).exit, { reason: "poweroff" });
  } finally {
    channel.port1.close();
    channel.port2.close();
  }
});
