import {
  blockDevice,
  bootConsole,
  bootMachine,
  consoleDevice,
  MachinePanicError,
} from "./index.ts";
import type { MachinePlugin } from "./plugin.ts";
import assert from "node:assert/strict";
import test from "node:test";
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

async function run_machine(mode: string) {
  const output = { text: "" };
  const machine = await bootMachine({
    args: [`lifecycle=${mode}`],
    cpus: 1,
    plugins: [
      bootConsole(output_sink(output)),
      root(),
      consoleDevice(closed_input(), output_sink(output)),
    ],
    initcpio,
  });
  return { machine, output };
}

test("guest lifecycle terminates the host", async (t) => {
  await t.test("resolves after poweroff", async () => {
    const { machine } = await run_machine("poweroff");
    await machine.closed;
  });

  await t.test("rejects after a panic with diagnostics visible", async () => {
    const { machine, output } = await run_machine("panic");
    await assert.rejects(machine.closed, MachinePanicError);
    assert.match(output.text, /Kernel panic - not syncing/);
  });
});

test("a booted hook failure closes the machine before bootMachine rejects", async () => {
  const failure = new Error("booted hook failed");
  let machine_closed: Promise<void> | undefined;
  const plugin: MachinePlugin = {
    configure() {},
    booted(machine) {
      machine_closed = machine.closed;
      throw failure;
    },
  };

  await assert.rejects(
    bootMachine({
      cpus: 1,
      initcpio,
      plugins: [root(), plugin],
    }),
    (error) => error === failure,
  );
  assert(machine_closed);
  await machine_closed;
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
  machine.close();
  await machine.closed;
});
