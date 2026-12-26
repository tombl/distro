import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout } from "node:timers/promises";
import { bootMachine } from "../machine/index.ts";
import { guestAgent, SystemError } from "./index.ts";
import { ext4_root_device, ext4_rootfs } from "../../test/assets.ts";
import { boot_system, guest_test } from "../../test/guest.ts";
import { collect } from "../../test/helpers.ts";

guest_test("guest", async (t, fixture) => {
  const guest = await fixture.spawn();

  await t.test("configures the network", async () => {
    const network_configuration = await guest.exec(["sh", "-c", "ip address; ip route"]);
    const [output, error, status] = await Promise.all([
      collect(network_configuration.stdout),
      collect(network_configuration.stderr),
      network_configuration.status,
    ]);
    assert.deepEqual(status, { success: true, code: 0, signal: null });
    assert.equal(error.byteLength, 0);
    const configured_network = new TextDecoder().decode(output);
    assert.match(configured_network, /inet 192\.0\.2\.2\/24/);
    assert.match(configured_network, /default via 192\.0\.2\.1 dev eth0/);
  });

  await t.test("runs and collects a command", async () => {
    const result = await guest.run(["sh", "-c", "printf output; printf error >&2; exit 7"]);
    assert.deepEqual(result.status, { success: false, code: 7, signal: null });
    assert.equal(new TextDecoder().decode(result.stdout), "output");
    assert.equal(new TextDecoder().decode(result.stderr), "error");
  });

  await t.test("closes stdin for a collected command", async () => {
    const result = await guest.run(["cat"]);
    assert.deepEqual(result.status, { success: true, code: 0, signal: null });
    assert.equal(result.stdout.byteLength, 0);
    assert.equal(result.stderr.byteLength, 0);
  });

  await t.test("replaces the initramfs with the root it enters", async () => {
    await guest.fs.writeTextFile("/etc/overlay-write-test", "writable\n");
    assert.equal(await guest.fs.readTextFile("/etc/overlay-write-test"), "writable\n");
    assert.match(await guest.fs.readTextFile("/proc/mounts"), /^overlay \/ overlay rw/m);
    await assert.rejects(guest.fs.stat("/init"), { code: "ENOENT" });
  });

  await t.test("mounts devpts", async () => {
    const probe = await guest.exec([
      "sh",
      "-c",
      "test -c /dev/ptmx && grep -q ' /dev/pts devpts ' /proc/mounts",
    ]);
    const [error, status] = await Promise.all([collect(probe.stderr), probe.status]);
    assert.deepEqual(status, { success: true, code: 0, signal: null });
    assert.equal(error.byteLength, 0);
  });

  await t.test("mounts /dev/shm", async () => {
    // Every user can create files there, and nobody else's can be removed.
    assert.match(await guest.fs.readTextFile("/proc/mounts"), /^tmpfs \/dev\/shm tmpfs /m);
    assert.equal((await guest.fs.stat("/dev/shm")).mode & 0o7777, 0o1777);
  });
});

test("connect() gives up when it is aborted or the machine ends", async () => {
  const agent = guestAgent();
  const machine = await bootMachine({ cpus: 1, plugins: [agent] });
  const controller = new AbortController();
  const reason = new Error("enough");
  const aborted = assert.rejects(
    agent.connect(machine, { signal: controller.signal }),
    (error) => error === reason,
  );
  controller.abort(reason);
  await aborted;
  // The agent is still free for the next session.
  const guest = await agent.connect(machine);
  guest.disconnect();
  const ended = assert.rejects(agent.connect(machine), /machine ended/);
  machine.close();
  await ended;
});

for (const action of ["shutdown", "reboot"] as const) {
  test(`${action}() keeps what an ext4 root was given`, async () => {
    const disk = new Uint8Array(ext4_rootfs);
    const boot = async () => {
      const agent = guestAgent();
      const machine = await bootMachine({ cpus: 1, plugins: [ext4_root_device(disk), agent] });
      const guest = await agent.init(machine);
      await guest.fs.mkdir("/system");
      await guest.mount("/dev/vda", "/system", { type: "ext4" });
      await guest.enterRoot("/system");
      return { machine, guest };
    };
    const { machine, guest } = await boot();
    await guest.fs.writeTextFile("/kept", "kept\n");
    await guest[action]();
    await machine.closed;
    // Unmounting left nothing for the journal to replay.
    const incompatible = new DataView(disk.buffer, 1024).getUint32(0x60, true);
    assert.equal(incompatible & 0x4, 0);
    const again = await boot();
    assert.equal(await again.guest.fs.readTextFile("/kept"), "kept\n");
    // BusyBox's own command signals PID 1 too.
    await again.guest.exec([action === "shutdown" ? "poweroff" : "reboot"]);
    await again.machine.closed;
  });
}

test("enterRoot() leaves the guest as it was when it fails", async () => {
  const agent = guestAgent();
  const machine = await bootMachine({ cpus: 1, plugins: [agent] });
  const guest = await agent.init(machine);
  try {
    for (const path of ["/system/dev", "/system/sys"]) {
      await guest.fs.mkdir(path, { recursive: true });
    }
    await assert.rejects(guest.enterRoot("/system"), { code: "ENOENT" });
    for (const path of ["/init", "/dev/null", "/sys/block", "/proc/self"])
      await guest.fs.stat(path);
  } finally {
    machine.close();
    await machine.closed;
  }
});

test("reports a failed command on a machine without a console", async () => {
  const { guest, machine } = await boot_system();
  try {
    // The agent also prints a message about each failure to its stderr.
    for (let i = 0; i < 8; i++) {
      await assert.rejects(
        () => guest.exec(["no-such-program"]),
        (error) => error instanceof SystemError && error.code === "ENOENT",
      );
    }
  } finally {
    machine.close();
    await machine.closed;
  }
});

test("answers while programs keep its only CPU busy", { timeout: 30_000 }, async (t) => {
  const { guest, machine } = await boot_system();
  t.after(() => machine.close());
  await guest.exec(["sh", "-c", "sleep 1; exec awk 'BEGIN { while (1) i++ }'"]);
  await setTimeout(2000);
  // More calls at once than the client keeps connections for.
  await Promise.all(Array.from({ length: 8 }, () => guest.fs.stat("/tmp")));
  // These wait for work on every CPU.
  const { status } = await guest.run([
    "sh",
    "-c",
    "sync && echo 1 > /proc/sys/vm/drop_caches && umount /run",
  ]);
  assert.deepEqual(status, { success: true, code: 0, signal: null });
});

test("signals end a program that computes", { timeout: 30_000 }, async (t) => {
  const { guest, machine } = await boot_system();
  t.after(() => machine.close());
  for (const signal of ["SIGKILL", "SIGTERM", "SIGINT"] as const) {
    const program = await guest.exec([
      "awk",
      'BEGIN { print "computing"; fflush(); while (1) i++ }',
    ]);
    await program.stdout.getReader().read();
    await program.kill(signal);
    assert.deepEqual(await program.status, { success: false, code: 0, signal });
  }
});

test("limits the CPU time of a program that computes", { timeout: 30_000 }, async (t) => {
  const { guest, machine } = await boot_system();
  t.after(() => machine.close());
  const start = performance.now();
  const { status } = await guest.run([
    "sh",
    "-c",
    "ulimit -t 1; exec awk 'BEGIN { while (1) i++ }'",
  ]);
  assert.equal(status.success, false);
  // It took ten times as long when each interrupt counted as one tick.
  assert.ok(performance.now() - start < 5000);
});

test("powers off while a program that ignores SIGTERM computes", { timeout: 30_000 }, async (t) => {
  const { guest, machine } = await boot_system();
  t.after(() => machine.close());
  const program = await guest.exec([
    "sh",
    "-c",
    `trap "" TERM; exec awk 'BEGIN { print "computing"; fflush(); while (1) i++ }'`,
  ]);
  await program.stdout.getReader().read();
  await guest.exec(["poweroff"]);
  await machine.closed;
});
