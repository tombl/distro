import {
  blockDevice,
  bootConsole,
  bootMachine,
  type BootMachineOptions,
  consoleDevice,
  type MachineExit,
  MachinePanicError,
} from "./index.ts";
import type { MachinePlugin } from "./plugin.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout } from "node:timers/promises";
import { guestAgent } from "../guest/index.ts";
import { read_artifact } from "../../test/artifact.ts";
import { boot_initramfs, lifecycle_rootfs } from "../../test/disks.ts";
import { closed_input } from "../../test/helpers.ts";
import { memory_storage } from "../../test/storage.ts";

const initcpio = await read_artifact(boot_initramfs);
const rootfs = await read_artifact(lifecycle_rootfs);
const root = () => blockDevice(memory_storage(rootfs));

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

async function run_machine(mode: string, options: Partial<BootMachineOptions> = {}) {
  const output = { text: "" };
  const machine = await bootMachine({
    ...options,
    args: [`lifecycle=${mode}`],
    cpus: 1,
    plugins: [
      bootConsole(output_sink(output)),
      root(),
      consoleDevice(closed_input(), output_sink(output)),
      ...(options.plugins ?? []),
    ],
    initcpio,
  });
  return { machine, output };
}

/** A disk that finishes closing when the test says so. */
function slow_disk() {
  const closing = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const device = blockDevice({
    capacity: 0,
    read: () => 0,
    close() {
      closing.resolve();
      return finish.promise;
    },
  });
  return { device, closing: closing.promise, finish: finish.resolve };
}

test("a poweroff waits for devices to close, unless the plug is pulled", async () => {
  for (const pulled of [false, true]) {
    const { device, closing, finish } = slow_disk();
    const { machine } = await run_machine("poweroff", { plugins: [device] });
    let exited = false;
    void machine.exited.then(() => (exited = true));
    await closing;
    await setTimeout(50);
    assert.equal(exited, false);
    if (pulled) await machine.close();
    else finish();
    assert.deepEqual(await machine.exited, { reason: pulled ? "kill" : "poweroff" });
    finish();
    await device.virtio.closed;
  }
});

test("a panic is a crash, with its diagnostics visible", async () => {
  const { machine, output } = await run_machine("panic");
  const exit = await machine.exited;
  assert(exit.reason === "crash");
  assert(exit.error instanceof MachinePanicError);
  assert.match(output.text, /Kernel panic - not syncing/);
});

test("a booted hook failure closes the machine before bootMachine rejects", async () => {
  const failure = new Error("booted hook failed");
  let exited: Promise<MachineExit> | undefined;
  const plugin: MachinePlugin = {
    configure() {},
    booted(machine) {
      exited = machine.exited;
      throw failure;
    },
  };
  const booting = bootMachine({
    cpus: 1,
    initcpio,
    plugins: [root(), plugin],
  });
  await assert.rejects(booting, (error) => error === failure);
  assert.deepEqual(await exited, { reason: "crash", error: failure });
});

test("a signal gives up booting, and pulls the plug on a running machine", async () => {
  const reason = new Error("enough");
  const disk = root();
  const booting = bootMachine({ cpus: 1, plugins: [disk], signal: AbortSignal.abort(reason) });
  await assert.rejects(booting, reason);
  await disk.virtio.closed;

  const agent = guestAgent();
  const controller = new AbortController();
  const machine = await bootMachine({ cpus: 1, plugins: [agent], signal: controller.signal });
  await agent.init(machine);
  controller.abort();
  assert.deepEqual(await machine.exited, { reason: "kill" });
});

test("a machine boots with less memory where the engine cannot reserve 4 GiB", async (t) => {
  const { Memory } = WebAssembly;
  // The same refusal that a phone gives.
  t.mock.property(
    WebAssembly,
    "Memory",
    class extends Memory {
      constructor(descriptor: WebAssembly.MemoryDescriptor) {
        if (descriptor.maximum! > 0x4000) throw new RangeError("could not allocate memory");
        super(descriptor);
      }
    },
  );
  const agent = guestAgent();
  const machine = await bootMachine({ cpus: 1, plugins: [agent] });
  const guest = await agent.init(machine);
  const meminfo = await guest.fs.readTextFile("/proc/meminfo");
  const total = Number(/MemTotal: +(\d+) kB/.exec(meminfo)![1]);
  assert.ok(total > 0.4 * 1024 ** 2 && total <= 1024 ** 2, `${total} kB`);
  await machine.close();
});
