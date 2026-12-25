import { blockDevice, consoleDevice } from "../devices/index.ts";
import { bootMachine, type BootMachineOptions, MachinePanicError } from "./index.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout } from "node:timers/promises";
import { guestAgent } from "../guest/index.ts";
import { read_artifact } from "../../test/artifact.ts";
import { boot_initramfs, lifecycle_rootfs } from "../../test/disks.ts";
import { closed_input } from "../../test/helpers.ts";
import { memory_storage } from "../../test/storage.ts";

const initramfs = await read_artifact(boot_initramfs);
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
    devices: [
      root(),
      consoleDevice(closed_input(), output_sink(output)),
      ...(options.devices ?? []),
    ],
    initramfs: [initramfs],
    bootConsole: output_sink(output),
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
    // The caller's /init replaces the agent, which would not power off.
    const { machine } = await run_machine("poweroff", { devices: [guestAgent(), device] });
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

test("a boot that fails closes its devices, but not another machine's", async () => {
  const agent = guestAgent();
  const owned = root();
  const machine = await bootMachine({ cpus: 1, devices: [agent, owned] });
  let owned_closed = false;
  void owned.virtio.closed.then(() => (owned_closed = true));

  const failure = new Error("archive failed to load");
  const output = new WritableStream<Uint8Array>();
  for (const [options, expected] of [
    [{ initramfs: [Promise.reject(failure)] }, failure],
    [{ signal: AbortSignal.abort(failure) }, failure],
    [{ devices: [owned] }, /already belongs to a machine/],
  ] as const) {
    const disk = root();
    const booting = bootMachine({
      cpus: 1,
      bootConsole: output,
      ...options,
      devices: [...("devices" in options ? options.devices : []), disk],
    });
    await assert.rejects(booting, expected);
    await disk.virtio.closed;
    assert.equal(output.locked, false);
  }

  const guest = await agent.init(machine);
  assert.equal((await guest.fs.readFile("/dev/vda")).byteLength > 0, true);
  assert.equal(owned_closed, false);
  await machine.close();
});

test("the caller's arguments follow the devices', and its signal pulls the plug", async () => {
  const agent = guestAgent();
  const controller = new AbortController();
  const machine = await bootMachine({
    cpus: 1,
    args: ["order=caller"],
    devices: [{ args: ["order=one"] }, agent, { args: ["order=two"] }],
    signal: controller.signal,
  });
  const guest = await agent.init(machine);
  const cmdline = await guest.fs.readTextFile("/proc/cmdline");
  assert.deepEqual(cmdline.match(/(?<=order=)\w+/g), ["one", "two", "caller"]);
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
  const machine = await bootMachine({ cpus: 1, devices: [agent] });
  const guest = await agent.init(machine);
  const meminfo = await guest.fs.readTextFile("/proc/meminfo");
  const total = Number(/MemTotal: +(\d+) kB/.exec(meminfo)![1]);
  assert.ok(total > 0.4 * 1024 ** 2 && total <= 1024 ** 2, `${total} kB`);
  await machine.close();
});
