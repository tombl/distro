// Exercise guest-initiated power transitions and shutdown requests to the guest agent.

import assert from "node:assert/strict";
import test from "node:test";
import {
  blockDevice,
  bootConsole,
  bootMachine,
  consoleDevice,
  type Machine,
  serveDevice,
  workerDevice,
} from "../../src/machine/index.ts";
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

/** Counts the machine's boots, through the booted hook every boot runs. */
function boot_counter() {
  const counter = {
    boots: 0,
    plugin: {
      configure() {},
      booted() {
        counter.boots += 1;
      },
    } satisfies MachinePlugin,
  };
  return counter;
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

async function boot_agentless(reboot: "restart" | "exit", mode: "poweroff" | "reboot") {
  const early = text_sink();
  const console = text_sink();
  const counter = boot_counter();
  const machine = await bootMachine({
    args: [`lifecycle=${mode}`],
    cpus: 1,
    reboot,
    plugins: [
      bootConsole(early.stream),
      lifecycle_assets.boot(),
      lifecycle_assets.root(),
      consoleDevice(closed_input(), console.stream),
      counter.plugin,
    ],
  });
  return { machine, early: early.output, console: console.output, counter };
}

test("a raw machine reports a guest power-off without an agent", async () => {
  const { machine, console } = await boot_agentless("exit", "poweroff");
  assert.deepEqual(await within(20_000, machine.exited), { reason: "poweroff" });
  assert.match(console.text, /lifecycle: powering off/);
});

test("with reboot: exit, a guest reboot ends the machine", async () => {
  const { machine } = await boot_agentless("exit", "reboot");
  assert.deepEqual(await within(20_000, machine.exited), { reason: "reboot" });
});

test("repeated guest reboots restart the machine until it is killed", async () => {
  // lifecycle=reboot reboots on every boot; the host stops it.
  const { machine, early, counter } = await boot_agentless("restart", "reboot");
  try {
    await within(30_000, machine.nextBoot);
    await within(30_000, machine.nextBoot);
    assert.ok(counter.boots >= 3);
    assert.ok((early.text.match(/Linux version/g)?.length ?? 0) >= 2);
  } finally {
    machine.kill();
  }
  assert.deepEqual(await machine.exited, { reason: "kill" });
});

test("a reboot restarts a device served over a port", async () => {
  const channel = new MessageChannel();
  const rootfs = lifecycle_assets.rootfs;
  serveDevice(
    channel.port2,
    blockDevice({
      capacity: rootfs.byteLength,
      read(offset, target) {
        const source = rootfs.subarray(offset, offset + target.byteLength);
        target.set(source);
        return source.byteLength;
      },
    }),
  );
  const root = await workerDevice(channel.port1);
  const console = text_sink();
  let machine: Machine | undefined;
  try {
    machine = await bootMachine({
      args: ["lifecycle=reboot"],
      cpus: 1,
      plugins: [lifecycle_assets.boot(), root, consoleDevice(closed_input(), console.stream)],
    });
    await within(30_000, machine.nextBoot);
    await within(30_000, machine.nextBoot);
    assert.ok((console.output.text.match(/lifecycle: rebooting/g)?.length ?? 0) >= 2);
  } finally {
    machine?.kill();
    channel.port1.close();
    channel.port2.close();
  }
});
