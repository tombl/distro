import assert from "node:assert/strict";
import test from "node:test";
import { bootMachine } from "../../src/machine/index.ts";
import { vsockDevice } from "../../src/devices/index.ts";
import { type Guest, guestAgent } from "../../src/guest/index.ts";
import { mountRoot, rootDevice } from "./system.ts";

// How long a connection waits by default for a guest that has never answered.
const BOOT_TIMEOUT_MS = 5000;

const loop = (rounds: number) => `BEGIN { while (i < ${rounds}) i++ }`;

/** Boots a guest with one CPU, and finds how long to compute on it for twice BOOT_TIMEOUT_MS. */
async function small_guest() {
  const agent = guestAgent();
  const machine = await bootMachine({ cpus: 1, devices: [rootDevice(), agent] });
  const guest = await agent.init(machine);
  await mountRoot(guest);
  const sample = 1_000_000;
  const start = performance.now();
  await guest.run(["awk", loop(sample)]);
  const rounds = Math.ceil((sample * 2 * BOOT_TIMEOUT_MS) / (performance.now() - start));
  return { machine, guest, rounds };
}

async function compute(guest: Guest, rounds: number) {
  const program = await guest.spawn(["sh", "-c", `sleep 1; exec awk '${loop(rounds)}'`]);
  // By now the session keeps one idle connection, so concurrent calls need more.
  await new Promise((resolve) => setTimeout(resolve, 1500));
  return program;
}

test("calls wait for a guest that computes on every CPU", { timeout: 120_000 }, async () => {
  const { machine, guest, rounds } = await small_guest();
  await using _ = machine;
  // The guest may compute faster than it did for the sample.
  for (let times = 1, waited = 0; waited <= BOOT_TIMEOUT_MS; times *= 2) {
    const program = await compute(guest, rounds * times);
    const start = performance.now();
    await Promise.all(Array.from({ length: 4 }, () => guest.fs.stat("/tmp")));
    waited = performance.now() - start;
    assert.equal((await program.status).success, true);
  }
});

test(
  "calls to a guest that computes on every CPU end with its machine",
  {
    timeout: 120_000,
  },
  async () => {
    const { machine, guest, rounds } = await small_guest();
    await compute(guest, rounds);
    const calls = Array.from({ length: 4 }, () => guest.fs.stat("/tmp"));
    const settled = Promise.allSettled(calls);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const start = performance.now();
    await machine[Symbol.asyncDispose]();
    for (const { status } of await settled) assert.equal(status, "rejected");
    const waited = performance.now() - start;
    assert.ok(waited < 2000, `the calls ended ${waited} ms after the machine`);
  },
);

// The kernel cannot interrupt a program that makes no system calls. Only the
// CPU it runs on may wait for it: a connection from the host must reach another.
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
