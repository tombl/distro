// SPDX-License-Identifier: MIT

// Times what people do with a machine, each against the same thing on native
// Linux. README.md explains the workloads and how to read the results.
//
//   node bench/workloads/run.ts [options]
//
//   --rounds <n>       fresh boots of each kind, alternating with native (3)
//   --only <a,b>       workloads whose name starts with one of these
//   --cpus <list>      host CPUs to pin everything to (0-7)
//   --chromium <path>  Playwright's browsers, to time a page as well
//   --profile          also run each workload under perf, and break it down
//   --out <directory>  where results go (a temporary one)
//   --native <path>    native.nix's result, instead of building it
//   --prepared <dir>   the images an earlier run made, such as on another machine
//
// Needs `pnpm artifacts` and `pnpm --filter=lowland build` first. It refuses to
// measure a kernel other than the pinned one, or JavaScript older than src/.

import { execFileSync, spawnSync } from "node:child_process";
import {
  createReadStream,
  existsSync,
  globSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { appendFile, mkdir, mkdtemp, rename, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { homedir, loadavg, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { workStore } from "../../ci/store.ts";
import { type Artifact, build as lowland_build, overlayStore } from "../../src/build/index.ts";
import { diskStore } from "../../src/node/index.ts";
import { zlib } from "../../src/pkgs/index.ts";
import { build, write } from "../../test/build.ts";
import { median } from "../virtio/stats.ts";
import { disk, inputs, PACKAGES, repository } from "./image.ts";
import type { Task } from "./guest.ts";
import type { Sample } from "./host.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const { values: flags } = parseArgs({
  options: {
    rounds: { type: "string", default: "3" },
    only: { type: "string", default: "" },
    cpus: { type: "string", default: "0-7" },
    chromium: { type: "string" },
    profile: { type: "boolean", default: false },
    out: { type: "string" },
    native: { type: "string" },
    prepared: { type: "string" },
  },
});

/** Workloads that share a boot: each boot repeats the quick ones and runs the slow ones once. */
const GROUPS: { reps: number; names: string[] }[] = [
  {
    reps: 3,
    names: ["untar", "git-clone", "git-status", "loop-200", "pipe-256M", "zlib-configure"],
  },
  { reps: 2, names: ["zlib-make-j1", "zlib-make-j4"] },
  { reps: 1, names: ["xz-configure", "xz-make-j1", "xz-make-j4"] },
  { reps: 1, names: ["sqlite-compile", "sqlite-link", "sqlite-link"] },
  { reps: 1, names: ["micro"] },
];
const only = flags.only.split(",").filter(Boolean);
const wanted = (name: string) => !only.length || only.some((prefix) => name.startsWith(prefix));
const HTTP = ["http-1000", "http-64M", "websocket-1000", "download-64M", "apk-add"];

/** What also runs in a page. The native column is the same sandbox as Node's. */
const PAGE = ["zlib-configure", "zlib-make-j4", "loop-200", "pipe-256M", "micro"];

function check_assets() {
  const kernel = join(root, "assets/vmlinux.wasm");
  const recipe = readFileSync(join(root, "../../bootstrap/by-name/linux/package.nix"), "utf8");
  const pin = /rev = "([0-9a-f]{40})"/.exec(recipe)![1]!;
  const bytes = readFileSync(kernel);
  const at = bytes.indexOf("Linux version ");
  const version = /^Linux version (\S+) .*?#([0-9a-f]{8})/.exec(
    bytes.toString("latin1", at, at + 300),
  );
  if (version?.[2] !== pin.slice(0, 8))
    throw new Error(
      `assets/ has kernel ${version?.[2]}, not ${pin.slice(0, 8)}: run pnpm artifacts`,
    );
  const built = statSync(join(root, "dist/machine/worker.js")).mtimeMs;
  const newer = globSync("src/**/*.ts", { cwd: root }).filter(
    (path) => !path.includes("/tests/") && statSync(join(root, path)).mtimeMs > built,
  );
  if (newer.length)
    throw new Error(`dist/ is older than ${newer[0]}: run pnpm --filter=lowland build`);
  return `Linux ${version[1]} (${version[2]})`;
}

const kernel = check_assets();
const out = flags.out ?? (await mkdtemp(join(tmpdir(), "lowland-workloads-")));
await mkdir(out, { recursive: true });

// Prepare. Everything here is built once and then read from the store.
const native = realpathSync(
  flags.native ??
    execFileSync(
      "nix",
      [
        ...["build", "--impure", "--no-link", "--print-out-paths", "--expr"],
        `let f = builtins.getFlake "${join(root, "../..")}"; w = f.legacyPackages.\${builtins.currentSystem};
       in (import f.inputs.nixpkgs { }).callPackage ${root}bench/workloads/native.nix {
         inherit (w) llvm-toolchain sysroot; }`,
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
    ).trim(),
);

const cache = join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "lowland/bench");
const prepared = flags.prepared ?? cache;

/** Keeps a copy of a result on the host, named by its content. */
async function keep(name: string, artifact: Artifact) {
  const file = `${name}-${(await build(artifact)).hash!.slice(0, 16)}`;
  const target = join(cache, file);
  if (!existsSync(target)) {
    const partial = `${target}.${process.pid}`;
    await write(artifact, partial);
    await rename(partial, target);
  }
  return file;
}

if (!flags.prepared) {
  await mkdir(cache, { recursive: true });
  const names = {
    disk: await keep("disk", disk),
    inputs: await keep("inputs", inputs),
    repository: await keep("repository", repository),
  };
  // The workload builds zlib with only its last step to do. This store gets
  // the inputs, and then a build of its own, since a step's record stays in
  // the store that supplied it.
  const own = diskStore(join(cache, "store"));
  for (const store of [overlayStore(own, workStore()), own])
    await lowland_build(zlib(), { store, offline: store === own });
  await writeFile(join(cache, "prepared.json"), JSON.stringify(names));
}
const names = JSON.parse(readFileSync(join(prepared, "prepared.json"), "utf8"));
const image = join(prepared, names.disk);
const files = join(prepared, names.inputs);
const packages = join(prepared, names.repository);
const store = join(prepared, "store");

// What a page would reach: a web server on this machine.
const server = createServer((request, response) => {
  const path = decodeURIComponent(request.url!.split("?")[0]!);
  const file = path.startsWith("/apk/") ? packages + path.slice(4) : `${files}/www${path}`;
  if (path.includes("..") || !existsSync(file)) return void response.writeHead(404).end();
  response.writeHead(200, { "content-length": statSync(file).size });
  createReadStream(file).pipe(response);
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

interface Result {
  samples: Sample[];
  micro: Record<string, string>;
  notes: Record<string, unknown>;
  offset: number;
  rss: number;
}

/** Runs a script of this directory in its own process, on the chosen CPUs. */
async function child(script: string, argument: unknown, perf?: string): Promise<Result> {
  const { spawn } = await import("node:child_process");
  const node = [process.execPath, fileURLToPath(new URL(script, import.meta.url))];
  const command = perf
    ? [
        ...[
          "perf",
          "record",
          "--quiet",
          "-F",
          "2000",
          "-e",
          "cpu-clock:u",
          "-k",
          "CLOCK_MONOTONIC",
        ],
        ...[
          "--switch-events",
          "--sample-cpu",
          "-m",
          "512K",
          "-o",
          perf,
          "--",
          node[0]!,
          "--perf-basic-prof",
          node[1]!,
        ],
      ]
    : node;
  const started = spawn("taskset", ["-c", flags.cpus, ...command, JSON.stringify(argument)], {
    stdio: ["ignore", "pipe", "inherit"],
    cwd: root,
  });
  let output = "";
  for await (const chunk of started.stdout) output += chunk;
  const line = output.trim().split("\n").at(-1);
  if (!line?.startsWith("{")) throw new Error(`${script} printed no result: ${output}`);
  return JSON.parse(line);
}

const results = new Map<
  string,
  { guest: number[]; cold: number[]; native: number[]; processes?: number }
>();
const micro = new Map<string, { guest: number[]; native: number[]; unit: string }>();
const row = (name: string) => {
  let entry = results.get(name);
  if (!entry) results.set(name, (entry = { guest: [], cold: [], native: [] }));
  return entry;
};

async function record(side: "guest" | "native", result: Partial<Result> & { samples: Sample[] }) {
  // The first of a name in a boot is cold, if the boot has another.
  const seen = new Map<string, number>();
  for (const sample of result.samples) seen.set(sample.name, (seen.get(sample.name) ?? 0) + 1);
  const first = new Set<string>();
  for (const { name, ms, processes } of result.samples) {
    const script = !/^(boot|build)-/.test(name);
    const cold = side === "guest" && script && !first.has(name) && seen.get(name)! > 1;
    first.add(name);
    row(name)[cold ? "cold" : side].push(ms);
    if (processes && side === "guest") row(name).processes = processes;
  }
  const page = result.samples.some(({ name }) => name.endsWith("(Chromium)"));
  for (const [base, value] of Object.entries(result.micro ?? {})) {
    const name = page ? `${base} (Chromium)` : base;
    const [number, unit] = value.split(" ");
    let entry = micro.get(name);
    if (!entry) micro.set(name, (entry = { guest: [], native: [], unit: unit! }));
    entry[side].push(Number(number));
  }
  await appendFile(
    join(out, "raw.jsonl"),
    JSON.stringify({ side, load: loadavg(), ...result }) + "\n",
  );
}

const options = { native, inputs: files, origin, packages: PACKAGES };
const rounds = Number(flags.rounds);
const load = [loadavg()[0]!];
const tasks: { task: Task; native: unknown }[] = [];
for (const { reps, names } of GROUPS) {
  const chosen = names.filter(wanted);
  if (!chosen.length) continue;
  // Making and linking need what the workload before them left.
  if (chosen.includes("sqlite-link") && !chosen.includes("sqlite-compile"))
    chosen.unshift("sqlite-compile");
  tasks.push({
    task: {
      kind: "guest",
      disk: image,
      cpus: 4,
      reps,
      names: chosen,
      http: false,
      origin,
      packages: [],
    },
    native: { kind: "script", reps, names: chosen, options },
  });
}
if (HTTP.some(wanted))
  tasks.push({
    task: {
      kind: "guest",
      disk: image,
      cpus: 4,
      reps: 1,
      names: [],
      http: true,
      origin,
      packages: [...PACKAGES],
    },
    native: { kind: "network", options },
  });
if (wanted("build-zlib"))
  tasks.push({ task: { kind: "build", store, repeat: 2 }, native: { kind: "build", options } });
if (wanted("boot-node"))
  tasks.push({ task: { kind: "boot", repeat: 3 }, native: { kind: "boot", options } });

/** One workload that fails leaves the others to run, and fails the command at its end. */
async function attempt(run: () => Promise<void>) {
  try {
    await run();
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
  load.push(loadavg()[0]!);
}

for (let round = 0; round < rounds; round++) {
  for (const { task, native } of tasks) {
    await attempt(async () => record("native", await child("./native-run.ts", native)));
    await attempt(async () => record("guest", await child("./guest.ts", task)));
  }
  if (flags.chromium) {
    const page = {
      browsers: flags.chromium,
      disk: image,
      packages,
      options,
      boot: wanted("boot-chromium"),
      http: HTTP.some(wanted),
      names: PAGE.filter(wanted),
    };
    await attempt(async () => {
      const result = await child("./chromium.ts", page);
      await record("guest", result);
      await record("native", { samples: (result as unknown as { native: Sample[] }).native });
    });
  }
  console.error(`round ${round + 1} of ${rounds}, load ${loadavg()[0]!.toFixed(1)}`);
}

const cell = (values: number[], digits = 0) =>
  values.length
    ? `${median(values).toFixed(digits)} (${Math.min(...values).toFixed(digits)}-${Math.max(...values).toFixed(digits)})`
    : "";
const lines = [
  `${kernel}, Node ${process.version}, CPUs ${flags.cpus}, ${rounds} rounds, ` +
    `load ${Math.min(...load).toFixed(1)}-${Math.max(...load).toFixed(1)}`,
  "",
  "Milliseconds: median (lowest-highest).",
  "",
  "| workload | native | Lowland | ratio | first run | runs | processes |",
  "|---|--:|--:|--:|--:|--:|--:|",
];
for (const [name, { guest, cold, native: own, processes }] of results) {
  // The sandbox is the same beside a page.
  const native = own.length ? own : (results.get(name.replace(" (Chromium)", ""))?.native ?? []);
  // Quick ones need a decimal.
  const digits = Math.min(...guest, ...native) < 50 ? 1 : 0;
  const ratio = guest.length && native.length ? (median(guest) / median(native)).toFixed(2) : "";
  lines.push(
    `| ${name} | ${cell(native, digits)} | ${cell(guest, digits)} | ${ratio} | ${cell(cold, digits)} | ${native.length}/${guest.length} | ${processes ?? ""} |`,
  );
}
if (micro.size) {
  lines.push("", "| microbenchmark | native | Lowland | ratio |", "|---|--:|--:|--:|");
  for (const [name, { guest, native: own, unit }] of micro) {
    const native = own.length ? own : micro.get(name.replace(" (Chromium)", ""))!.native;
    lines.push(
      `| ${name} | ${median(native).toPrecision(3)} ${unit} | ${median(guest).toPrecision(3)} ${unit} | ${(median(guest) / median(native)).toFixed(1)} |`,
    );
  }
}
await writeFile(join(out, "summary.md"), lines.join("\n") + "\n");
console.log(lines.join("\n"));

if (flags.profile) {
  // One boot per group, apart from the timed ones, as profiling slows them.
  let index = 0;
  for (const { task } of tasks) {
    const data = join(out, `profile-${index++}.data`);
    const result = await child("./guest.ts", task, data).catch(console.error);
    if (!result) {
      process.exitCode = 1;
      continue;
    }
    await writeFile(`${data}.json`, JSON.stringify(result));
    const report = spawnSync(
      process.execPath,
      [fileURLToPath(new URL("./profile.ts", import.meta.url)), data],
      {
        encoding: "utf8",
        maxBuffer: 1 << 28,
      },
    );
    await appendFile(join(out, "breakdown.md"), report.stdout);
    process.stdout.write(report.stdout);
    process.stderr.write(report.stderr);
  }
}
server.close();
console.error(`results are in ${out}`);
process.exit();
