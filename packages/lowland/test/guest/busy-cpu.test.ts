import assert from "node:assert/strict";
import test from "node:test";
import { bootMachine } from "../../src/machine/index.ts";
import { vsockDevice } from "../../src/devices/index.ts";
import { guestAgent } from "../../src/guest/index.ts";
import { mountRoot, rootDevice } from "./system.ts";

/** Boots a guest whose only CPU runs a loop without system calls. */
async function busy_guest() {
  const agent = guestAgent();
  const machine = await bootMachine({ cpus: 1, devices: [rootDevice(), agent] });
  const guest = await agent.init(machine);
  await mountRoot(guest);
  const program = await guest.spawn(["awk", "BEGIN { while (1) i++ }"]);
  void program.status.catch(() => {});
  await new Promise((resolve) => setTimeout(resolve, 500));
  return { machine, guest, program };
}

test("a guest that computes on every CPU answers calls", { timeout: 120_000 }, async (t) => {
  const { machine, guest, program } = await busy_guest();
  await using _ = machine;
  let worst = 0;
  for (let i = 0; i < 10; i++) {
    const start = performance.now();
    // The session keeps one idle connection, so concurrent calls need more.
    await Promise.all(Array.from({ length: 4 }, () => guest.fs.stat("/tmp")));
    worst = Math.max(worst, performance.now() - start);
  }
  t.diagnostic(`the slowest calls took ${worst} ms`);
  assert.ok(worst < 5000, `calls took ${worst} ms`);
  await program.kill("SIGKILL");
  assert.equal((await program.status).signal, "SIGKILL");
});

test(
  "calls to a guest that computes on every CPU end with its machine",
  { timeout: 120_000 },
  async () => {
    const { machine, guest } = await busy_guest();
    const settled = Promise.allSettled(Array.from({ length: 4 }, () => guest.fs.stat("/tmp")));
    const start = performance.now();
    await machine[Symbol.asyncDispose]();
    await settled;
    const waited = performance.now() - start;
    assert.ok(waited < 2000, `the calls ended ${waited} ms after the machine`);
  },
);

// A CPU that runs a program without system calls takes interrupts late, so a
// connection from the host must reach another.
async function connect_while_computing(other_cpu?: readonly string[]) {
  const vsock = vsockDevice();
  const agent = guestAgent(vsock);
  await using machine = await bootMachine({ cpus: 2, devices: [rootDevice(), agent] });
  const guest = await agent.init(machine);
  await mountRoot(guest);

  // The worst CPU to compute on is the one the receive queue interrupts.
  const irq = `awk '/-rx$/ { sub(":", "", $1); print $1 }' /proc/interrupts`;
  const { stdout } = await guest.run(["sh", "-ec", `cat /proc/irq/$(${irq})/smp_affinity_list`]);
  const cpu = new TextDecoder().decode(stdout).trim();
  assert.match(cpu, /^\d+$/);
  if (other_cpu) await guest.spawn(["taskset", "-c", `${1 - Number(cpu)}`, ...other_cpu]);
  // The program starts after a second, so that it cannot hold up spawn()'s own
  // reply, which may wait for the same CPU.
  const compute = `sleep 1; exec taskset -c ${cpu} awk 'BEGIN { while (i < 4000000) i++ }'`;
  const program = await guest.spawn(["sh", "-c", compute]);
  await new Promise((resolve) => setTimeout(resolve, 1500));

  const start = performance.now();
  const connection = await vsock.connect(1025, { timeoutMs: 60_000 });
  const connected = performance.now();
  connection.close();
  assert.equal((await program.status).success, true);
  const waited = connected - start;
  const remaining = performance.now() - connected;
  assert.ok(
    waited < remaining,
    `connecting took ${waited} ms, and the program ended ${remaining} ms later`,
  );
}

test("a program computing on one CPU does not hold up vsock", { timeout: 120_000 }, () =>
  connect_while_computing(),
);

test(
  "a program computing on one CPU does not hold up vsock when the other is never idle",
  { timeout: 120_000 },
  () => connect_while_computing(["dd", "if=/dev/zero", "of=/dev/null", "bs=1"]),
);
