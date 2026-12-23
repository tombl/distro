// SPDX-License-Identifier: MIT
//
// Times file operations in a machine on a host directory shared by virtio-fs,
// on a filesystem in the host's memory, and on the guest's own tmpfs.
//
//   node bench/fs/files.ts --seed <seed.erofs> [options]
//
//   --backends node,memory,tmpfs   what to measure
//   --dir <path>       where NodeFS keeps its files (default: a temporary directory)
//   --files <n>        files per round (512)
//   --rounds <n>       rounds, of which the first is a warm-up (6)
//   --megabytes <n>    size of the bulk file (32)
//   --machines <n>     machines sharing the directory at once (1)
//   --cache            let the guest cache names and attributes
//   --calls            also count and time the calls the device makes
//   --json             print results as JSON
//
// The seed is the build system's (`nix build .#build-seed`), whose compiler
// builds the guest program.

import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { parseArgs } from "node:util";
import { guestAgent, MountFlags } from "../../src/guest/index.ts";
import { blockDevice, entropyDevice, fileSystemDevice, type FS } from "../../src/devices/index.ts";
import { bootMachine } from "../../src/machine/index.ts";
import { fileStorage, NodeFS } from "../../src/node/index.ts";
import { memoryFS } from "./memory.ts";

const { values: options } = parseArgs({
  options: {
    seed: { type: "string" },
    backends: { type: "string", default: "node,memory,tmpfs" },
    dir: { type: "string", default: tmpdir() },
    files: { type: "string", default: "512" },
    rounds: { type: "string", default: "6" },
    megabytes: { type: "string", default: "32" },
    machines: { type: "string", default: "1" },
    cache: { type: "boolean", default: false },
    calls: { type: "boolean", default: false },
    json: { type: "boolean", default: false },
  },
});
if (!options.seed) throw new Error("--seed <seed.erofs> is required");
const seed = options.seed;
const program = await readFile(new URL("files.c", import.meta.url));

type Calls = Map<string, { count: number; ms: number }>;

/** Counts a filesystem's calls and the time until each settles. */
function counted<T extends object>(filesystem: T, calls: Calls): T {
  const wrapped = new Map<PropertyKey, unknown>();
  return new Proxy(filesystem, {
    get(target, key) {
      const value = Reflect.get(target, key, target);
      if (typeof value !== "function") return value;
      let wrapper = wrapped.get(key);
      if (!wrapper) {
        wrapper = async (...args: unknown[]) => {
          const start = performance.now();
          try {
            return await value.apply(target, args);
          } finally {
            const entry = calls.get(String(key)) ?? { count: 0, ms: 0 };
            entry.count++;
            entry.ms += performance.now() - start;
            calls.set(String(key), entry);
          }
        };
        wrapped.set(key, wrapper);
      }
      return wrapper;
    },
  });
}

async function boot(filesystem?: FS<object, unknown>) {
  const agent = guestAgent();
  const devices = [
    agent,
    entropyDevice(),
    blockDevice(await fileStorage(seed), { serial: "seed" }),
  ];
  if (filesystem) {
    devices.push(
      fileSystemDevice(filesystem as FS<object, unknown> & { flush(): void; fsync(): void }, {
        tag: "bench",
        cache: options.cache,
      }),
    );
  }
  const machine = await bootMachine({ cpus: 1, devices });
  const guest = await agent.init(machine);
  await guest.fs.mkdir("/system");
  await guest.mount("/dev/disk/by-id/virtio-seed", "/system", {
    type: "erofs",
    flags: MountFlags.RDONLY,
  });
  await guest.mount("tmpfs", "/system/tmp", { type: "tmpfs" });
  await guest.enterRoot("/system");
  await guest.fs.mkdir("/tmp/bench");
  if (filesystem) await guest.mount("bench", "/tmp/bench", { type: "virtiofs" });
  await guest.fs.writeFile("/tmp/files.c", program);
  await run(["cc", "-O2", "-o", "/tmp/files", "/tmp/files.c"]);

  async function run(argv: string[]) {
    const child = await guest.spawn(argv, {
      env: { PATH: "/usr/bin:/bin" },
      stdio: ["null", "pipe", "pipe"],
    });
    const [status, stdout, stderr] = await Promise.all([
      child.status,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    if (!status.success) throw new Error(`${argv[0]} failed: ${stderr}`);
    return stdout;
  }
  return { machine, run };
}

const median = (values: number[]) => values.toSorted((a, b) => a - b)[values.length >> 1]!;

const report: Record<string, Record<string, number>> = {};
for (const backend of options.backends.split(",")) {
  const directory = backend === "node" ? await mkdtemp(join(options.dir, "lowland-bench-")) : "";
  const shared = backend === "memory" ? memoryFS() : undefined;
  const calls: Calls = new Map();
  const open = (): FS<object, unknown> | undefined => {
    if (backend === "tmpfs") return undefined;
    const filesystem = shared ?? new NodeFS(directory);
    return (options.calls ? counted(filesystem, calls) : filesystem) as FS<object, unknown>;
  };
  const guests = await Promise.all(
    Array.from({ length: Number(options.machines) }, () => boot(open())),
  );
  try {
    calls.clear();
    const before = performance.eventLoopUtilization();
    const outputs = await Promise.all(
      guests.map(({ run }, i) =>
        run([
          "/tmp/files",
          "/tmp/bench",
          `m${i}`,
          options.files,
          options.rounds,
          options.megabytes,
        ]),
      ),
    );
    const { utilization } = performance.eventLoopUtilization(before);
    const samples = new Map<string, number[]>();
    for (const output of outputs) {
      const seen = new Map<string, number>();
      for (const line of output.trim().split("\n")) {
        const [name, value] = line.split(" ") as [string, string];
        const round = seen.get(name) ?? 0;
        seen.set(name, round + 1);
        if (round > 0) samples.set(name, [...(samples.get(name) ?? []), Number(value)]);
      }
    }
    report[backend] = Object.fromEntries(Array.from(samples, ([name, all]) => [name, median(all)]));
    report[backend].host_busy = Math.round(utilization * 100) / 100;
    if (options.calls) {
      for (const [name, { count, ms }] of calls) {
        console.error(
          `${backend} ${name}: ${count} calls, ${((ms * 1000) / count).toFixed(1)} us each`,
        );
      }
    }
  } finally {
    await Promise.all(guests.map(({ machine }) => machine[Symbol.asyncDispose]()));
    if (directory) await rm(directory, { recursive: true, force: true });
  }
}
if (options.json) console.log(JSON.stringify(report));
else console.table(report);
