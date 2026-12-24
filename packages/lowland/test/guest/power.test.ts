// Exercise guest-initiated power transitions and requests to the guest agent.

import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { blockDevice, memoryStorage } from "../../src/devices/index.ts";
import { bootMachine, type Device } from "../../src/machine/index.ts";
import { GuestSession, type Lane } from "../../src/guest/conn.ts";
import { guestAgent } from "../../src/guest/index.ts";
import { ext4_rootfs } from "./assets.ts";
import { mountRoot, rootDevice } from "./system.ts";

async function boot(t: TestContext, devices: readonly Device[] = [rootDevice()]) {
  const agent = guestAgent();
  const machine = await bootMachine({ cpus: 1, devices: [...devices, agent] });
  t.after(() => machine[Symbol.asyncDispose]());
  const guest = await agent.init(machine);
  return { machine, guest };
}

/** Boots the test system as an overlay root. */
async function boot_system(t: TestContext) {
  const booted = await boot(t);
  await mountRoot(booted.guest);
  return booted;
}

/** Boots `disk`, the ext4 test system, as a writable root. */
async function boot_ext4(t: TestContext, disk: Uint8Array) {
  const storage = memoryStorage(disk, { writable: true });
  const booted = await boot(t, [blockDevice(storage, { serial: "root" })]);
  const { guest } = booted;
  await guest.fs.mkdir("/system");
  await guest.mount("/dev/disk/by-id/virtio-root", "/system", { type: "ext4" });
  await guest.enterRoot("/system");
  return booted;
}

/** Whether an ext4 image's journal needs recovery: EXT4_FEATURE_INCOMPAT_RECOVER. */
function needs_recovery(disk: Uint8Array) {
  return (new DataView(disk.buffer, disk.byteOffset + 1024).getUint32(0x60, true) & 0x4) !== 0;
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

/** Replaces the session's exchanges until the returned function restores them. */
function intercept(
  t: TestContext,
  replace: (exchange: GuestSession["exchange"]) => GuestSession["exchange"],
) {
  const exchange = GuestSession.prototype.exchange;
  const restore = () => (GuestSession.prototype.exchange = exchange);
  GuestSession.prototype.exchange = replace(exchange);
  t.after(restore);
  return restore;
}

test("BusyBox commands in the guest end the machine", async (t) => {
  for (const [command, reason] of [
    ["poweroff", "poweroff"],
    ["halt", "poweroff"],
    ["reboot", "reboot"],
  ] as const) {
    await t.test(command, async (t) => {
      const { machine, guest } = await boot_system(t);
      // PID 1's shutdown ends this session, so the command may not report.
      await guest.run([command]).catch(() => {});
      assert.deepEqual(await within(20_000, machine.exited), { reason });
    });
  }
});

test("a reboot in the guest keeps an ext4 root's data for the next machine", async (t) => {
  const disk = new Uint8Array(ext4_rootfs);
  {
    const { machine, guest } = await boot_ext4(t, disk);
    await guest.fs.writeTextFile("/reboot-test", "kept\n");
    await guest.run(["reboot"]).catch(() => {});
    assert.deepEqual(await within(30_000, machine.exited), { reason: "reboot" });
  }
  // PID 1 unmounted the root, so its journal is clean.
  assert.equal(needs_recovery(disk), false);
  const { guest } = await boot_ext4(t, disk);
  assert.equal(await guest.fs.readTextFile("/reboot-test"), "kept\n");
  assert.deepEqual(await guest.shutdown({ timeoutMs: 20_000 }), { reason: "poweroff" });
});

for (const [action, reason] of [
  ["shutdown", "poweroff"],
  ["reboot", "reboot"],
] as const) {
  test(`guest.${action}() ends the machine through the agent and keeps writes`, async (t) => {
    const disk = new Uint8Array(ext4_rootfs);
    const { machine, guest } = await boot_ext4(t, disk);
    await guest.fs.writeTextFile("/power-test", "synced\n");
    assert.deepEqual(await within(20_000, guest[action]()), { reason });
    assert.deepEqual(await machine.exited, { reason });
    // Asking again reports the same exit.
    assert.deepEqual(await guest[action](), { reason });
    assert.equal(needs_recovery(disk), false);
    const next = await boot_ext4(t, disk);
    assert.equal(await next.guest.fs.readTextFile("/power-test"), "synced\n");
  });
}

test("shutdown after the machine was stopped reports the existing exit", async (t) => {
  const { machine, guest } = await boot_system(t);
  await machine[Symbol.asyncDispose]();
  assert.deepEqual(await guest.shutdown(), { reason: "kill" });
  assert.deepEqual(await guest.reboot(), { reason: "kill" });
});

test("a lost reply after signalling PID 1 still allows a clean shutdown", async (t) => {
  const { machine, guest } = await boot_system(t);
  intercept(
    t,
    (exchange) =>
      function <T>(this: GuestSession, fn: (lane: Lane) => Promise<T>) {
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
      },
  );
  assert.deepEqual(await within(20_000, guest.shutdown()), { reason: "poweroff" });
  assert.deepEqual(await within(20_000, machine.exited), { reason: "poweroff" });
});

test("a failed reboot request leaves the guest running", async (t) => {
  const { guest } = await boot_system(t);
  const restore = intercept(t, () => () => Promise.reject(new Error("injected: no lane")));
  await assert.rejects(guest.reboot());
  restore();
  assert.equal((await guest.run(["true"])).status.success, true);
  assert.deepEqual(await guest.shutdown(), { reason: "poweroff" });
});

test("a rejected reboot request does not cancel a queued shutdown", async (t) => {
  const { guest } = await boot_system(t);
  const restore = intercept(
    t,
    () =>
      function () {
        restore();
        return Promise.reject(new Error("injected: no lane"));
      },
  );
  const failed = assert.rejects(guest.reboot());
  const exit = guest.shutdown();
  await failed;
  assert.deepEqual(await within(20_000, exit), { reason: "poweroff" });
});

test("shutdown takes a deadline too long for a timer", async (t) => {
  const { guest } = await boot_system(t);
  assert.deepEqual(await guest.shutdown({ timeoutMs: Infinity }), { reason: "poweroff" });
});

for (const action of ["shutdown", "reboot"] as const) {
  test(`${action} enforces its deadline when the agent stops responding`, async (t) => {
    const { machine, guest } = await boot_system(t);
    intercept(t, () => () => new Promise<never>(() => {}));
    assert.deepEqual(await within(5000, guest[action]({ timeoutMs: 100 })), { reason: "kill" });
    assert.deepEqual(await machine.exited, { reason: "kill" });
  });
}
