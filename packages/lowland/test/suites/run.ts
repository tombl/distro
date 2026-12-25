#!/usr/bin/env node
// SPDX-License-Identifier: MIT

// Runs the programs' own test suites in a guest or natively. README.md says how.
//
//   run.ts PROGRAM... [--match REGEXP] [--native] [--out DIRECTORY] [--jobs N]
//          [--shard I/N] [--limit SECONDS] [--update]

import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import type { Artifact, BuildResult } from "../../src/build/index.ts";
import { blockDevice, consoleDevice, entropyDevice } from "../../src/devices/index.ts";
import { type Guest, guestAgent, MountFlags } from "../../src/guest/index.ts";
import { mount_overlay } from "../../src/internal/overlay.ts";
import { bootMachine } from "../../src/machine/index.ts";
import { build, read } from "../build.ts";
import { extras, type Program, PROGRAMS, release, system } from "./suites.ts";

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    jobs: { type: "string", default: "2" },
    limit: { type: "string" },
    match: { type: "string", default: "" },
    native: { type: "boolean", default: false },
    out: { type: "string" },
    /** Runs one part of N, counted from 1. */
    shard: { type: "string", default: "1/1" },
    update: { type: "boolean", default: false },
  },
});
const programs = positionals.length ? (positionals as Program[]) : PROGRAMS;
for (const program of programs)
  if (!PROGRAMS.includes(program)) throw new Error(`there is no suite for ${program}`);

const [shard, shards] = options.shard.split("/").map(Number) as [number, number];
if (!(shard >= 1 && shard <= shards)) throw new Error("--shard takes I/N, such as 1/4");

/** Seconds before run.sh kills a test. A guest is slower. */
const LIMIT = Number(options.limit ?? (options.native ? 90 : 900));

/**
 * Parts that a guest leaves out. These read holes of a file of 8 GB, which take
 * memory in its tmpfs, so they stall it and lose the tests beside them.
 */
const TOO_BIG: Partial<Record<Program, string[]>> = { tar: ["171", "173"] };

/** How many tests one run.sh gets. Starting it costs little beside most tests. */
const BATCH: Partial<Record<Program, number>> = {
  coreutils: 6,
  sed: 6,
  grep: 6,
  diffutils: 6,
  findutils: 10,
  gawk: 10,
  tar: 6,
};

interface Result {
  status: string;
  log: string;
}
type Results = Map<string, Result>;

/** Something that runs a command, and gives its output, or undefined when it was too slow. */
type Run = (argv: string[], seconds: number) => Promise<string | undefined>;
interface Side {
  start(): Promise<{ run: Run; stop(): Promise<void> }>;
}

const ENVIRONMENT = {
  PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
  HOME: "/tmp",
  LC_ALL: "C",
  TZ: "UTC0",
  USER: "tester",
  LOGNAME: "tester",
  SHELL: "/bin/sh",
};

function parse(output: string, results: Results) {
  let last: Result | undefined;
  let log: string[] = [];
  for (const line of output.split("\n")) {
    const found = /^@ ([A-Z]+) (.*)$/.exec(line);
    if (found) {
      last = { status: found[1]!, log: "" };
      log = [];
      results.set(found[2]!, last);
    } else if (line.startsWith("| ")) {
      log.push(line.slice(2));
    }
    if (last && last.status !== "PASS" && !found) last.log = log.slice(-200).join("\n");
  }
}

async function run_parts(program: Program, parts: string[], side: Side, results: Results) {
  const size = BATCH[program] ?? 1;
  const waiting: string[][] = [];
  for (let i = 0; i < parts.length; i += size) waiting.push(parts.slice(i, i + size));
  const total = waiting.length;
  let done = 0;
  while (waiting.length) {
    const machine = await side.start();
    let broken = false;
    await Promise.all(
      Array.from({ length: Number(options.jobs) }, async () => {
        while (!broken) {
          const batch = waiting.shift();
          if (!batch) return;
          const output = await machine.run(
            ["sh", "/run.sh", program, ...batch],
            batch.length * LIMIT + 30,
          );
          if (output === undefined) {
            broken = true;
            if (batch.length > 1) waiting.push(...batch.map((part) => [part]));
            else results.set(batch[0]!, { status: "ERROR", log: "stalled the machine" });
            console.error(`${program}: ${batch.join(" ")} stalled the machine`);
          } else {
            const count = results.size;
            parse(output, results);
            if (results.size === count && !batch.some((part) => results.has(part)))
              throw new Error(`${program}: ${batch.join(" ")} gave no result:\n${output}`);
            if (++done % 20 === 0) console.error(`${program}: ${done} of ${total}`);
          }
        }
      }),
    );
    await machine.stop();
  }
}

function guest_side(root: BuildResult): Side {
  return {
    async start() {
      const agent = guestAgent();
      const machine = await bootMachine({
        cpus: Number(options.jobs),
        devices: [
          agent,
          entropyDevice(),
          blockDevice(await root.disk()),
          consoleDevice(
            new ReadableStream(),
            new WritableStream({ write: (chunk) => void process.stderr.write(chunk) }),
          ),
        ],
      });
      const guest: Guest = await agent.init(machine);
      await guest.fs.mkdir("/lower");
      await guest.mount("/dev/vda", "/lower", { type: "erofs", flags: MountFlags.RDONLY });
      await mount_overlay(guest, "/system", ["/lower"], "/rw");
      await guest.mount("tmpfs", "/system/tmp", { type: "tmpfs", data: "mode=1777,size=1g" });
      await guest.enterRoot("/system");
      const decoder = new TextDecoder();
      const setup = await guest.run([
        "sh",
        "-c",
        "hostname lowland && find /out -type d -exec chown 1000:100 {} +",
      ]);
      if (!setup.status.success) throw new Error(decoder.decode(setup.stderr));
      return {
        async run(argv, seconds) {
          const timeout = new Promise<undefined>((resolve) =>
            setTimeout(resolve, seconds * 1000).unref(),
          );
          const command = guest
            .run(["/usr/bin/chroot", "--userspec=1000:100", "--groups=100", "/", ...argv], {
              stdio: ["null", "pipe", "stdout"],
              env: { ...ENVIRONMENT, LIMIT: String(LIMIT) },
            })
            .then(({ stdout }) => decoder.decode(stdout))
            .catch((error: unknown) => {
              console.error(error);
              return undefined;
            });
          return Promise.race([command, timeout]);
        },
        stop: () => machine.close(),
      };
    },
  };
}

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/** Runs a command in a root with the musl tools from native.nix and `source` at /out. */
function sandbox(tools: string, source: string, writable: boolean, argv: string[], env: object) {
  const bind = writable
    ? ["--bind", source, "/out"]
    : ["--overlay-src", source, "--tmp-overlay", "/out"];
  const variables = { ...ENVIRONMENT, ...env };
  return spawn(
    "bwrap",
    [
      ...["--unshare-all", "--die-with-parent", "--new-session", "--uid", "1000", "--gid", "100"],
      ...["--hostname", "lowland", "--clearenv"],
      ...["--ro-bind", "/nix/store", "/nix/store", "--ro-bind", join(tools, "bin"), "/usr/bin"],
      ...["--ro-bind", join(tools, "sbin"), "/bin"],
      ...["--ro-bind", here("etc"), "/etc", "--proc", "/proc", "--dev", "/dev"],
      ...["--size", String(1024 ** 3), "--tmpfs", "/tmp"],
      ...["--ro-bind", here("run.sh"), "/run.sh", "--ro-bind", here("build.sh"), "/build.sh"],
      ...["--ro-bind", here("xargs.sh"), "/xargs.sh"],
      ...bind,
      ...["--chdir", "/out"],
      ...Object.entries(variables).flatMap(([name, value]) => ["--setenv", name, String(value)]),
      ...argv,
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
}

const cache = join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "lowland/suites");

/** Unpacks a release with its own file times, which tell make what is up to date. */
async function unpack(program: Program, directory: string) {
  rmSync(directory, { recursive: true, force: true });
  mkdirSync(directory);
  const { archive, fixes } = release(program);
  const put = async (artifact: Artifact, name: string) => {
    const path = join(cache, name);
    writeFileSync(path, await read(await build(artifact)));
    return path;
  };
  const file = await put(archive, `${program}.archive`);
  execFileSync("tar", ["-xf", file, "-C", directory, "--strip-components=1"]);
  for (const [i, fix] of fixes.entries())
    execFileSync("patch", ["-p0", "-s", "-i", await put(fix, `${program}.${i}.patch`)], {
      cwd: directory,
    });
  for (const [name, artifact] of Object.entries(extras(program)))
    writeFileSync(join(directory, name), await read(await build(artifact)));
}

async function native_side(program: Program): Promise<{ side: Side; list: string }> {
  mkdirSync(cache, { recursive: true });
  const nix = (file: string) =>
    execFileSync("nix", ["build", "--impure", "--no-link", "--print-out-paths", "-f", here(file)], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
    }).trim();
  const tools = process.env.SUITES_NATIVE_ROOT ?? nix("native.nix");
  const source = join(cache, `${program}-native`);
  if (!existsSync(source)) {
    const partial = `${source}.partial`;
    await unpack(program, partial);
    const child = sandbox(tools, partial, true, ["sh", "/build.sh", program], {
      PATH: `${tools}/cc:/usr/bin:/bin`,
      CORES: options.jobs,
      CPPFLAGS: `-I${tools}/include`,
      LDFLAGS: `-static -L${tools}/lib`,
      // GCC 15 defaults to C23, in which `()` means no arguments. Clang defaults to this.
      CFLAGS: "-O2 -std=gnu17",
      NIX_HARDENING_ENABLE: "",
    });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    const status = await new Promise((resolve) => child.once("close", resolve));
    writeFileSync(join(cache, `${program}-native.log`), output);
    if (status !== 0) throw new Error(`${program} failed to build\n${output.slice(-3000)}`);
    renameSync(partial, source);
  }
  const side: Side = {
    start: async () => ({
      run: (argv, seconds) =>
        new Promise((resolve) => {
          const child = sandbox(tools, source, false, argv, { LIMIT });
          const chunks: Buffer[] = [];
          const timer = setTimeout(() => child.kill("SIGKILL"), seconds * 1000);
          child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
          child.stderr.pipe(process.stderr);
          child.once("close", (_, signal) => {
            clearTimeout(timer);
            resolve(signal ? undefined : Buffer.concat(chunks).toString());
          });
        }),
      stop: async () => {},
    }),
  };
  return { side, list: readFileSync(join(source, "LIST"), "utf8") };
}

/**
 * expected.tsv has each test whose result differs between native Linux and a
 * guest, with both results and the cause, from README.md. A test that fails
 * the same way on both isn't ours, and isn't listed.
 */
type Where = "native" | "lowland";
interface Row {
  native: string;
  /** "flaky" allows anything. */
  lowland: string;
  cause: string;
}
const EXPECTED = new URL("expected.tsv", import.meta.url);
const expected = new Map<string, Row>();
if (existsSync(EXPECTED))
  for (const line of readFileSync(EXPECTED, "utf8").split("\n")) {
    if (!line || line.startsWith("#")) continue;
    const [test, native, lowland, cause = ""] = line.split("\t") as [
      string,
      string,
      string,
      string,
    ];
    expected.set(test, { native, lowland, cause });
  }

/** Where the results of the last run on each side are. */
const results_file = (program: Program, side: Where) =>
  join(options.out ?? cache, `${program}.${side}.json`);

/** What isn't a pass, a known failure included, unless the test didn't run. */
const kind = (status = "missing") => (["XFAIL", "ERROR"].includes(status) ? "FAIL" : status);

/** Compares both sides' last results, and says whether each difference is expected. */
function compare(program: Program, parts: Set<string>): boolean {
  const [native, lowland] = (["native", "lowland"] as const).map((side) =>
    existsSync(results_file(program, side))
      ? (JSON.parse(readFileSync(results_file(program, side), "utf8")) as Record<string, Result>)
      : {},
  ) as [Record<string, Result>, Record<string, Result>];
  if (!Object.keys(native).length || !Object.keys(lowland).length) return true;
  let same = true;
  for (const test of [...new Set([...Object.keys(native), ...Object.keys(lowland)])].sort()) {
    // "173 name" and "du: du-k-works" are in parts 173 and du.
    if (!parts.has(test.split(/[: ]/, 1)[0]!)) continue;
    const id = `${program}/${test}`;
    const result = { native: kind(native[test]?.status), lowland: kind(lowland[test]?.status) };
    const row = expected.get(id);
    if (options.update) {
      if (row?.lowland === "flaky") continue;
      if (result.native === result.lowland) expected.delete(id);
      else expected.set(id, { ...result, cause: row?.cause ?? "" });
    } else if (row?.lowland !== "flaky") {
      const wanted = row ?? { native: result.native, lowland: result.native };
      if (result.lowland === wanted.lowland) continue;
      same = false;
      console.log(
        `\n${id}: ${result.lowland}, natively ${result.native}, expected ${wanted.lowland}\n${lowland[test]?.log ?? ""}`,
      );
    }
  }
  return same;
}

const where: Where = options.native ? "native" : "lowland";
for (const program of programs) {
  const began = performance.now();
  let side: Side;
  let list: string;
  if (options.native) ({ side, list } = await native_side(program));
  else {
    const root = await build(system(program));
    side = guest_side(root);
    list = await (await root.read("/out/LIST")).text();
  }
  const match = new RegExp(options.match);
  const parts = list
    .split(/\s+/)
    .filter((part) => part && match.test(part))
    .filter((part) => options.native || !TOO_BIG[program]?.includes(part))
    .filter((_, index) => index % shards === shard - 1);
  const results: Results = new Map();
  const ready = performance.now();
  await run_parts(program, parts, side, results);
  const counts: Record<string, number> = {};
  for (const { status } of results.values()) counts[status] = (counts[status] ?? 0) + 1;
  console.log(
    `${where} ${program}: ${Object.entries(counts)
      .map(([status, n]) => `${n} ${status}`)
      .join(", ")}` +
      `, built in ${((ready - began) / 1000).toFixed(0)} s, ran in ${((performance.now() - ready) / 1000).toFixed(0)} s`,
  );
  mkdirSync(options.out ?? cache, { recursive: true });
  const file = results_file(program, where);
  // Part of a suite replaces only its own results.
  const before =
    (options.match || shards > 1) && existsSync(file)
      ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, Result>)
      : {};
  const all = { ...before, ...Object.fromEntries(results) };
  writeFileSync(
    file,
    JSON.stringify(
      Object.fromEntries(Object.entries(all).sort(([a], [b]) => (a < b ? -1 : 1))),
      null,
      1,
    ),
  );
  if (!compare(program, new Set(parts))) process.exitCode = 1;
}
if (options.update)
  writeFileSync(
    EXPECTED,
    `# test\tnative\tlowland\tcause, from README.md\n${[...expected]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([test, { native, lowland, cause }]) => `${[test, native, lowland, cause].join("\t")}\n`)
      .join("")}`,
  );
process.exit();
