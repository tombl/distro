import { blockDevice, consoleDevice } from "lowland/devices";
import { bootMachine } from "lowland/machine";
import assert from "node:assert/strict";
import test from "node:test";
import { memory_storage, read_artifact } from "lowland/test";
import { boot_initramfs, console_rootfs } from "./disks.ts";

const initramfs = await read_artifact(boot_initramfs);
const root = blockDevice(memory_storage(await read_artifact(console_rootfs)));

function output_sink(output: { text: string }) {
  const decoder = new TextDecoder();
  return new WritableStream<Uint8Array>({
    write(chunk) {
      output.text += decoder.decode(chunk, { stream: true });
    },
    close() {
      output.text += decoder.decode();
    },
  });
}

test("console preserves input queued before boot", { timeout: 45_000 }, async (t) => {
  const output = { text: "" };
  const input = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("queued before boot\n"));
      controller.close();
    },
  });
  const machine = await bootMachine({
    cpus: 1,
    devices: [root, consoleDevice(input, output_sink(output))],
    initramfs: [initramfs],
  });
  t.after(() => machine.close());

  assert.deepEqual(await machine.exited, { reason: "poweroff" });
  assert.match(output.text, /console-input: queued before boot/, output.text);
});
