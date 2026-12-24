import assert from "node:assert/strict";
import test from "node:test";
import { bootMachine } from "../../src/machine/index.ts";
import { type Guest, guestAgent } from "../../src/guest/index.ts";
import { cpu_time } from "./assets.ts";
import { mountRoot, rootDevice } from "./system.ts";

test("CPU time is split between user code and the kernel", { timeout: 120_000 }, async (t) => {
  const agent = guestAgent();
  await using machine = await bootMachine({ cpus: 1, devices: [rootDevice(), agent] });
  const guest = await agent.init(machine);
  await mountRoot(guest);
  await guest.fs.writeFile("/tmp/cpu-time", cpu_time);
  await guest.fs.chmod("/tmp/cpu-time", 0o755);
  const { status, stdout, stderr } = await guest.run(["/tmp/cpu-time"]);
  const text = new TextDecoder();
  const output = text.decode(stdout) + text.decode(stderr);
  t.diagnostic(output);
  assert.deepEqual(status, { success: true, code: 0, signal: null }, output);
});

async function observeBusyTask(
  script: string,
  check: (guest: Guest, output: string) => Promise<void> | void,
) {
  const agent = guestAgent();
  await using machine = await bootMachine({ cpus: 2, devices: [rootDevice(), agent] });
  const guest = await agent.init(machine);
  await mountRoot(guest);
  await guest.fs.writeFile("/tmp/cpu-time", cpu_time);
  await guest.fs.chmod("/tmp/cpu-time", 0o755);

  // Keep the observer on the other CPU, including its children. A guest
  // worker cannot be preempted to run them in the middle of the wait.
  const { stdout, stderr, status } = await guest.run([
    "taskset",
    "-c",
    "0",
    "sh",
    "-ec",
    `
      PROBE=busy taskset -c 1 /tmp/cpu-time busy &
      p=$!
      while ! test -f /tmp/ready; do sleep 0.01; done
      ${script}
      wait "$p"
    `,
  ]);
  const text = new TextDecoder();
  assert.ok(status.success, text.decode(stderr));
  await check(guest, text.decode(stdout));
}

test("procfs reports live CPU time between system calls", { timeout: 30_000 }, async (t) => {
  await observeBusyTask(
    `
      sample() {
        cat /proc/$p/stat /proc/$p/task/$p/stat
        head -3 /proc/stat
      }
      sample
      sleep 0.5
      sample
      sleep 1
      sample
      while ! test -f /tmp/done; do sleep 0.05; done
      sample
    `,
    (_, output) => {
      const lines = output
        .trim()
        .split("\n")
        .map((line) => line.split(/ +/));
      function sample(i: number) {
        return {
          task: Number(lines[i]![13]),
          thread: Number(lines[i + 1]![13]),
          user: Number(lines[i + 2]![1]),
          busy: Number(lines[i + 4]![1]),
          idle: Number(lines[i + 4]![4]),
        };
      }
      const start = sample(0);
      const mid = sample(5);
      const refreshed = sample(10);
      const end = sample(15);
      t.diagnostic(JSON.stringify({ start, mid, refreshed, end }));
      for (const field of ["task", "thread", "user", "busy"] as const) {
        const live = mid[field] - start[field];
        const total = end[field] - start[field];
        assert.ok(live >= 40, `${field} advanced by ${live} ticks in 500 ms`);
        assert.ok(refreshed[field] >= mid[field] + 85 && end[field] >= refreshed[field], field);
        assert.ok(total >= 270 && total <= 330, `${field} advanced by ${total} ticks in 3 s`);
      }
      assert.equal(refreshed.idle, start.idle);
    },
  );
});

test("top can refresh while a task makes no system calls", { timeout: 30_000 }, async (t) => {
  await observeBusyTask(
    `
      cat /proc/$p/cmdline > /tmp/args
      cat /proc/$p/environ > /tmp/env
      top -b -d 1 -n 2
      test ! -f /tmp/done || { echo "reading procfs stalled" >&2; exit 1; }
    `,
    async (guest, screen) => {
      assert.equal(await guest.fs.readTextFile("/tmp/args"), "/tmp/cpu-time\0busy\0");
      assert.ok((await guest.fs.readTextFile("/tmp/env")).split("\0").includes("PROBE=busy"));
      const rows = screen.split("\n").filter((line) => line.endsWith("/tmp/cpu-time busy"));
      t.diagnostic(rows.join("\n"));
      assert.equal(rows.length, 2, screen);
      for (const row of rows) assert.match(row, /[3-6]\d\.\d +\/tmp\/cpu-time busy$/);
    },
  );
});
