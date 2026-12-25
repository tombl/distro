import { blockDevice, consoleDevice } from "lowland/devices";
import { bootMachine } from "lowland/machine";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { test_asset } from "../../../scripts/test-assets.ts";

const initramfs = await test_asset("boot.cpio");
const disk_path = await test_asset("runner-console.erofs");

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
  const root = blockDevice({
    capacity: disk.byteLength,
    read(offset, target) {
      const source = disk.subarray(offset, offset + target.byteLength);
      target.set(source);
      return source.byteLength;
    },
  });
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
    initramfs: [readFile(initramfs)],
  });
  t.after(() => machine.close());

  assert.deepEqual(await machine.exited, { reason: "poweroff" });
  assert.match(output.text, /console-input: queued before boot/, output.text);
});
