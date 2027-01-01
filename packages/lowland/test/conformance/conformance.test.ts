// SPDX-License-Identifier: MIT

// Runs three standard test suites in guests, and compares each result with
// expected.txt. A test that isn't listed there must pass.
//
//   node --test packages/lowland/test/conformance/conformance.test.ts
//
// --test-name-pattern=ltp/fcntl runs the tests of that name only, SLOW=1 also
// runs the slow ones, and MACHINES is how many guests to run at once.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, describe, it, test, type TestContext } from "node:test";
import { blockDevice, consoleDevice, entropyDevice } from "../../src/devices/index.ts";
import { type Guest, guestAgent, MountFlags, UnmountFlags } from "../../src/guest/index.ts";
import { mount_overlay } from "../../src/internal/overlay.ts";
import { bootMachine, type Machine } from "../../src/machine/index.ts";
import { build_artifact } from "../artifact.ts";
import { closed_input } from "../helpers.ts";
import { memory_storage } from "../storage.ts";
import { inapplicable, parse_expected } from "./expected.ts";
import { conformance } from "./suites.ts";

const MACHINES = Number(process.env.MACHINES || 4);
/** How many tests a machine runs. Its page cache only grows. */
const TESTS_PER_MACHINE = 100;
const TIME_LIMIT_MS = 45_000;

const ENVIRONMENT = {
  PATH: "/suites/ltp/bin:/bin:/usr/bin:/sbin:/usr/sbin",
  TMPDIR: "/tmp/test",
  LTPROOT: "/suites/ltp",
  LTP_COLORIZE_OUTPUT: "n",
  LTP_DEV: "/dev/vdb",
  LTP_DEV_FS_TYPE: "ext2",
  LTP_RUNTIME_MUL: "0.05",
  KCONFIG_SKIP_CHECK: "1",
  // LTP then only checks that a sleep doesn't end early, not how late it ends.
  LTP_VIRT_OVERRIDE: "lowland",
};

/** Kills what the last test left running, and starts the next: sh -c START sh KEEP PROGRAM... */
const START = `keep=" $1 $$ "
shift
for process in /proc/[0-9]*; do
  case $keep in *" \${process#/proc/} "*) ;; *) kill -9 "\${process#/proc/}" 2>/dev/null ;; esac
done
exec "$@" </dev/null >/tmp/output 2>&1`;

const suites = await build_artifact(conformance);
const disk = await suites.disk();

interface System {
  readonly machine: Machine;
  readonly guest: Guest;
  /** The processes it started with. */
  readonly processes: string;
  readonly messages: string[];
  tests: number;
}

async function boot(): Promise<System> {
  const agent = guestAgent();
  const messages: string[] = [];
  const machine = await bootMachine({
    cpus: 4,
    devices: [
      agent,
      entropyDevice(),
      blockDevice(disk),
      blockDevice(memory_storage(new Uint8Array(320 * 1024 ** 2), { writable: true })),
      consoleDevice(
        closed_input(),
        new WritableStream({ write: (chunk) => void messages.push(Buffer.from(chunk).toString()) }),
      ),
    ],
  });
  const guest = await agent.init(machine);
  await guest.fs.mkdir("/lower");
  await guest.mount("/dev/vda", "/lower", { type: "erofs", flags: MountFlags.RDONLY });
  await mount_overlay(guest, "/system", ["/lower"], "/rw");
  await guest.enterRoot("/system");
  const processes: string[] = [];
  for await (const { name } of guest.fs.readDir("/proc"))
    if (/^\d+$/.test(name)) processes.push(name);
  await guest.run(["hostname", "lowland"]);
  return { machine, guest, processes: processes.join(" "), messages, tests: 0 };
}

const free: System[] = [];

type Result = readonly [status: "pass" | "fail" | "skip", reason?: string];

/** What an exit status means in each suite. */
function judge(name: string, code: number, output: string): Result {
  if (code === 0) return ["pass"];
  if (name.startsWith("posix/") && code === 4) return ["skip", "unsupported"];
  if (name.startsWith("posix/") && code === 5) return ["skip", "untested"];
  if (name.startsWith("ltp/") && code === 32)
    return ["skip", /TCONF\s*: (?:\S+\.c:\d+: )?(.*)/.exec(output)?.[1]];
  return ["fail", `exit status ${code}\n${output}`];
}

async function run(name: string, command: readonly string[]): Promise<Result> {
  const system = free.pop() ?? (await boot());
  const { guest, machine, messages, processes } = system;
  const ended = machine.exited.then((exit) => {
    throw exit.reason === "crash" ? exit.error : new Error("the machine ended");
  });
  ended.catch(() => {});
  const limit = AbortSignal.timeout(TIME_LIMIT_MS);
  // A thread that makes no system calls doesn't die, so don't wait for it.
  const stuck = new Promise<never>((_, reject) => {
    limit.addEventListener("abort", () => setTimeout(reject, 1000, limit.reason));
  });
  stuck.catch(() => {});
  let result: Result;
  try {
    const attempt = async () => {
      await guest.mount("tmpfs", "/tmp", { type: "tmpfs", data: "mode=1777,size=1g" });
      await guest.fs.mkdir("/tmp/test");
      await guest.fs.chmod("/tmp/test", 0o1777);
      const child = await guest.exec(["sh", "-c", START, "sh", processes, ...command], {
        cwd: "/tmp/test",
        env: ENVIRONMENT,
        signal: limit,
      });
      const { code, signal } = await child.status;
      await child.close();
      const output = code === 0 ? "" : (await guest.fs.readTextFile("/tmp/output")).slice(-3000);
      await guest.unmount("/tmp", { flags: UnmountFlags.DETACH });
      for await (const file of guest.fs.readDir("/dev/shm"))
        await guest.fs.remove(`/dev/shm/${file.name}`, { recursive: true });
      return signal ? (["fail", `ended by ${signal}`] as const) : judge(name, code, output);
    };
    result = await Promise.race([attempt(), ended, stuck]);
  } catch (error) {
    // What it had to say, if the machine can still tell.
    const output = await Promise.race([
      guest.fs.readTextFile("/tmp/output").catch(() => ""),
      new Promise<string>((resolve) => setTimeout(resolve, 1000, "")),
    ]);
    machine.close();
    return ["fail", [error, output.slice(-3000), messages.join("").slice(-3000)].join("\n")];
  }
  if (++system.tests < TESTS_PER_MACHINE) free.push(system);
  else machine.close();
  return result;
}

const expected = parse_expected(readFileSync(new URL("expected.txt", import.meta.url), "utf8"));

/** Tests that expected.txt names and no suite has. */
const unknown = new Set([...expected.known.keys(), ...expected.slow]);
/** How many tests don't run, by reason. */
const left_out = new Map<string, number>();
const leave_out = (reason: string) => left_out.set(reason, (left_out.get(reason) ?? 0) + 1);

const tests: { name: string; run: (t: TestContext) => Promise<void> }[] = [];
for (const suite of ["libc-test", "posix", "ltp"]) {
  const index = await (await suites.read(`/suites/${suite}/index`)).text();
  for (const line of index.trimEnd().split("\n")) {
    const [kind, name, ...rest] = line.trimEnd().split(" ") as [string, string, ...string[]];
    unknown.delete(name);
    const reason =
      inapplicable(name, kind === "error" ? line : "") ??
      (expected.slow.has(name) && !process.env.SLOW ? "slow" : undefined);
    if (reason) {
      leave_out(reason);
      continue;
    }
    const known = expected.known.get(name);
    tests.push({
      name: known ? `${name} (${known.status}: ${known.cause})` : name,
      async run(t) {
        let result: Result = ["pass"];
        if (kind === "error") result = ["fail", `does not compile: ${rest.join(" ")}`];
        if (kind === "run") {
          const [program, ...args] = rest;
          result = await run(name, [`/suites/${suite}/bin/${program}`, ...args]);
        }
        const [status, why = ""] = result;
        if (status === "skip" && inapplicable(name, why)) return t.skip(why);
        if (known?.status === "flaky") return t.diagnostic(`${status} ${why}`);
        const wanted = known?.status ?? "pass";
        assert.ok(status === wanted, `${status} instead of ${wanted}: ${why}`);
      },
    });
  }
}

test("expected.txt only lists tests that exist", (t) => {
  for (const [reason, count] of left_out) t.diagnostic(`${count} tests don't run: ${reason}`);
  assert.deepEqual([...unknown], []);
});

describe("conformance", { concurrency: MACHINES }, () => {
  after(() => {
    for (const { machine } of free) machine.close();
  });
  for (const { name, run } of tests) it(name, run);
});
