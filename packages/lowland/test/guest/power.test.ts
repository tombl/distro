// Exercise guest-initiated power-offs and shutdown requests to the guest agent.

import assert from "node:assert/strict";
import test from "node:test";
import { bootConsole, bootMachine, consoleDevice } from "../../src/machine/index.ts";
import type { MachinePlugin } from "../../src/machine/plugin.ts";
import { GuestSession, type Lane } from "../../src/guest/conn.ts";
import { guestAgent, type GuestAgent } from "../../src/guest/index.ts";
import { ext4_root_mount, ext4_rootfs, lifecycle_assets, root_mount } from "./assets.ts";
import { closed_input } from "./helpers.ts";

function text_sink() {
  const output = { text: "" };
  const decoder = new TextDecoder();
  const stream = new WritableStream<Uint8Array>({
    write(chunk) {
      output.text += decoder.decode(chunk, { stream: true });
    },
  });
  return { output, stream };
}

async function boot_agent(guest: GuestAgent, plugins: MachinePlugin[] = []) {
  return bootMachine({ cpus: 1, plugins: [guest, ...plugins] });
}

async function within<T>(ms: number, promise: Promise<T>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`not settled in ${ms} ms`)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

test("BusyBox commands in the guest power it off", async (t) => {
  for (const command of ["poweroff", "halt"]) {
    await t.test(command, async () => {
      const guest = guestAgent({ mounts: [root_mount()] });
      const machine = await boot_agent(guest);
      // PID 1's shutdown ends this session, so the command may not report.
      await guest.run([command]).catch(() => {});
      assert.deepEqual(await within(20_000, machine.exited), { reason: "poweroff" });
    });
  }
});

test("guest.shutdown() powers off through the agent and keeps writes", async () => {
  const disk = new Uint8Array(ext4_rootfs);
  const guest = guestAgent({ mounts: [ext4_root_mount(disk)] });
  const machine = await boot_agent(guest);
  await guest.fs.writeTextFile("/shutdown-test", "synced\n");
  assert.deepEqual(await within(20_000, guest.shutdown()), { reason: "poweroff" });
  assert.deepEqual(await machine.exited, { reason: "poweroff" });
  assert.deepEqual(await guest.shutdown(), { reason: "poweroff" });
  // PID 1 unmounted the root, so its journal is clean.
  const superblock = new DataView(disk.buffer, disk.byteOffset + 1024);
  assert.equal(superblock.getUint32(0x60, true) & 0x4, 0);
});

test("a lost reply after signalling PID 1 still allows a clean shutdown", async () => {
  const guest = guestAgent({ mounts: [root_mount()] });
  const machine = await boot_agent(guest);
  const exchange = GuestSession.prototype.exchange;
  GuestSession.prototype.exchange = function <T>(fn: (lane: Lane) => Promise<T>) {
    return exchange.call(this, (lane) =>
      fn({
        write: (bytes) => lane.write(bytes),
        // The agent has acted on the request and replied. Losing that
        // reply is the race under test. Failing before the agent has
        // read the request would be a different case, and a racy one.
        read: async (...args: Parameters<Lane["read"]>) => {
          await lane.read(...args);
          throw new Error("injected: the lane dropped with the reply");
        },
      }),
    ) as Promise<T>;
  };
  try {
    assert.deepEqual(await within(20_000, guest.shutdown()), { reason: "poweroff" });
  } finally {
    GuestSession.prototype.exchange = exchange;
    machine.kill();
  }
  assert.deepEqual(await within(20_000, machine.exited), { reason: "poweroff" });
});

test("an unattached agent has no machine to shut down", async () => {
  const guest = guestAgent();
  await assert.rejects(guest.shutdown(), /not attached/);
});

test("shutdown enforces its deadline when the agent stops responding", async () => {
  const guest = guestAgent({ mounts: [root_mount()] });
  const machine = await boot_agent(guest);
  const exchange = GuestSession.prototype.exchange;
  GuestSession.prototype.exchange = () => new Promise<never>(() => {});
  try {
    assert.deepEqual(await within(5000, guest.shutdown({ timeoutMs: 100 })), { reason: "kill" });
    assert.deepEqual(await machine.exited, { reason: "kill" });
  } finally {
    GuestSession.prototype.exchange = exchange;
    machine.kill();
  }
});

async function boot_agentless(mode: "poweroff") {
  const early = text_sink();
  const console = text_sink();
  const machine = await bootMachine({
    args: [`lifecycle=${mode}`],
    cpus: 1,
    plugins: [
      bootConsole(early.stream),
      lifecycle_assets.boot(),
      lifecycle_assets.root(),
      consoleDevice(closed_input(), console.stream),
    ],
  });
  return { machine, early: early.output, console: console.output };
}

test("a raw machine reports a guest power-off without an agent", async () => {
  const { machine, console } = await boot_agentless("poweroff");
  assert.deepEqual(await within(20_000, machine.exited), { reason: "poweroff" });
  assert.match(console.text, /lifecycle: powering off/);
});
