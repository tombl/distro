import assert from "node:assert/strict";
import test from "node:test";
import { guestAgent } from "../guest/index.ts";
import { root_device } from "../../test/assets.ts";
import { blockDevice, bootConsole, bootMachine } from "./index.ts";
import type { MachinePlugin } from "./plugin.ts";

test("plugins configure a machine, and finish booting, in array order", async () => {
  const calls: string[] = [];
  const plugin = (name: string): MachinePlugin => ({
    configure(setup) {
      calls.push(`configure ${name}`);
      setup.args.add(`order=${name}`);
    },
    async booted() {
      calls.push(`booting ${name}`);
      await new Promise((resolve) => setTimeout(resolve));
      calls.push(`booted ${name}`);
    },
  });
  const guest = guestAgent();
  const machine = await bootMachine({
    cpus: 1,
    args: ["order=caller"],
    plugins: [plugin("one"), root_device(), guest, plugin("two")],
  });
  try {
    assert.deepEqual(calls, [
      "configure one",
      "configure two",
      "booting one",
      "booted one",
      "booting two",
      "booted two",
    ]);
    const cmdline = await guest.fs.readTextFile("/proc/cmdline");
    assert.deepEqual(cmdline.match(/(?<=order=)\w+/g), ["caller", "one", "two"]);
  } finally {
    machine.close();
    await machine.closed;
  }
});

test("a failed configuration releases what earlier plugins contributed", async () => {
  const failure = new Error("configuration failed");
  const output = new WritableStream<Uint8Array>();
  let closed = false;
  const disk = blockDevice({
    capacity: 0,
    read: () => 0,
    close() {
      closed = true;
    },
  });

  await assert.rejects(
    bootMachine({
      cpus: 1,
      plugins: [
        bootConsole(output),
        disk,
        {
          configure() {
            throw failure;
          },
        },
      ],
    }),
    (error) => error === failure,
  );
  await disk.closed;
  assert.equal(closed, true);
  // The boot console lets go of its output once its pipe has ended.
  await new Promise((resolve) => setTimeout(resolve));
  output.getWriter().releaseLock();
});
