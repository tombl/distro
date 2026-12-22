import { blockDevice, consoleDevice, memoryStorage } from "lowland/devices";
import { bootMachine } from "lowland/machine";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { testAsset } from "../../../scripts/test-assets.ts";

const initramfs = await testAsset("boot.cpio");
const disk_path = await testAsset("runner-console.erofs");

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
  const disk = await readFile(disk_path);
  const root = blockDevice(memoryStorage(disk));
  const output = { text: "" };
  const input = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("queued before boot\n"));
      controller.close();
    },
  });
  const machine = await bootMachine({
    cpus: 1,
    initramfs: [readFile(initramfs)],
    devices: [root, consoleDevice(input, output_sink(output))],
  });
  t.after(() => machine[Symbol.asyncDispose]());

  assert.deepEqual(await machine.exited, { reason: "poweroff" });
  assert.match(output.text, /console-input: queued before boot/, output.text);
});
