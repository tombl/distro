#!/usr/bin/env node
// SPDX-License-Identifier: MIT

// Runs the programs' own test suites in a guest or natively. README.md says how.
//
//   run.ts PROGRAM... [--match REGEXP] [--native] [--out DIRECTORY] [--jobs N]
//          [--shard I/N] [--limit SECONDS] [--update]

import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import type { Artifact, BuildResult } from "../../src/build/index.ts";
import { blockDevice, consoleDevice, entropyDevice } from "../../src/devices/index.ts";
import {
  exitCode,
  type Guest,
  guestAgent,
  MountFlags,
  SystemError,
} from "../../src/guest/index.ts";
import { mount_overlay } from "../../src/internal/overlay.ts";
import { bootMachine } from "../../src/machine/index.ts";
import { build, read } from "../build.ts";
import {
  type Box,
  build_command,
  type Program,
  PROGRAMS,
  type Ran,
  type RunOptions,
  type Status,
  suite,
} from "./programs.ts";
import { extras, release, system } from "./suites.ts";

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

/** Seconds before a test is killed. A guest is slower. */
const LIMIT = Number(options.limit ?? (options.native ? 90 : 900));

/**
 * Parts that a guest leaves out. These read holes of a file of 8 GB, which take
 * memory in its tmpfs, so they stall it and lose the tests beside them.
 */
const TOO_BIG: Partial<Record<Program, string[]>> = { tar: ["171", "173"] };

interface Result {
  status: Status;
  log: string;
}
type Results = Map<string, Result>;

/** A command took so long that its box must have stalled. */
class Stalled extends Error {}

interface Machine {
  /** A box for one batch. Those of a guest share their files, and native ones don't. */
  open(): { box: Box; discard(): void };
  stop(): Promise<void>;
}
interface Side {
  start(): Promise<Machine>;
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

/** The end of a log, without what a terminal or JSON would mind. */
const tail = (log: string) =>
  log
    .replace(/[^\t\n -~]/g, "")
    .trimEnd()
    .split("\n")
    .slice(-200)
    .map((line) => line.slice(0, 300))
    .join("\n");

/** Runs a suite, or those of its parts that `wanted` picks, and gives the parts. */
async function run_suite(
  program: Program,
  side: Side,
  wanted: (parts: string[]) => string[],
  results: Results,
): Promise<string[]> {
  const { parts: list, run, batch: size = 1 } = suite(program);
  let machine = await side.start();
  const first = machine.open();
  const parts = wanted(await list(first.box));
  first.discard();
  const waiting: string[][] = [];
  for (let i = 0; i < parts.length; i += size) waiting.push(parts.slice(i, i + size));
  const total = waiting.length;
  let done = 0;
  let scratches = 0;
  for (;;) {
    let stalled = false;
    const work = async () => {
      while (!stalled) {
        const batch = waiting.shift();
        if (!batch) return;
        const { box, discard } = machine.open();
        const scratch = `/tmp/${++scratches}`;
        const env = { TMPDIR: scratch, HOME: scratch };
        try {
          await box.run(["mkdir", scratch]);
          await run({
            box: {
              read: box.read,
              run: (argv, options) =>
                box.run(argv, { ...options, env: { ...env, ...options?.env } }),
            },
            parts: batch,
            scratch,
            limit: LIMIT,
            report: (test, status, log = "") =>
              results.set(test, { status, log: status === "PASS" ? "" : tail(log) }),
          });
          await box.run(["chmod", "-R", "u+rwx", scratch]);
          await box.run(["rm", "-rf", scratch]);
          if (++done % 20 === 0) console.error(`${program}: ${done} of ${total}`);
        } catch (error) {
          if (!(error instanceof Stalled)) throw error;
          stalled = true;
          console.error(`${program}: ${batch.join(" ")} stalled: ${error.message}`);
          if (batch.length > 1) waiting.push(...batch.map((part) => [part]));
          else results.set(batch[0]!, { status: "ERROR", log: "stalled the machine" });
        } finally {
          discard();
        }
      }
    };
    await Promise.all(Array.from({ length: Number(options.jobs) }, work));
    await machine.stop();
    if (!waiting.length) return parts;
    machine = await side.start();
  }
}

/** The command that ends another after `limit` seconds, and how long to wait for either. */
const limited = (argv: string[], { limit, patience }: RunOptions = {}) => ({
  argv: limit === undefined ? argv : ["timeout", "-s", "KILL", String(limit), ...argv],
  seconds: patience ?? (limit ?? 60) + 60,
});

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
      const setup = await guest.run(["hostname", "lowland"]);
      const owned = await guest.run([
        ...["find", "/out", "-type", "d", "-exec", "chown", "1000:100", "{}", "+"],
      ]);
      for (const { status, stderr } of [setup, owned])
        if (!status.success) throw new Error(decoder.decode(stderr));
      const box: Box = {
        async run(argv, options = {}) {
          const { argv: command, seconds } = limited(argv, options);
          const stalled = Promise.withResolvers<never>();
          const timer = setTimeout(
            () => stalled.reject(new Stalled(`${argv.join(" ")} took ${seconds} s`)),
            seconds * 1000,
          );
          const user = ["--skip-chdir", "--userspec=1000:100", "--groups=100", "/"];
          await using stdin = options.stdin ? await guest.fs.open(options.stdin) : undefined;
          const ran = guest
            .run(["/usr/bin/chroot", ...user, ...command], {
              cwd: options.cwd ?? "/out",
              env: { ...ENVIRONMENT, ...options.env },
              stdio: [stdin ?? "null", "pipe", options.split ? "pipe" : "stdout"],
            })
            // The guest has run out of memory, say.
            .catch((error: unknown) => Promise.reject(new Stalled(String(error))));
          try {
            const { status, stdout, stderr } = await Promise.race([ran, stalled.promise]);
            return {
              code: exitCode(status),
              stdout: decoder.decode(stdout),
              stderr: decoder.decode(stderr),
            };
          } finally {
            clearTimeout(timer);
          }
        },
        read: (path) =>
          guest.fs.readFile(path).then(
            (data) => decoder.decode(data),
            (error: unknown) => {
              if (error instanceof SystemError && error.code === "ENOENT") return undefined;
              throw error;
            },
          ),
      };
      return { open: () => ({ box, discard() {} }), stop: () => machine.close() };
    },
  };
}

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/** Somewhere for native boxes to write: a tmpfs of limited size, which ends with this process. */
const scratch_root = process.env.SUITES_SCRATCH;

const scratch = (prefix: string) => mkdtempSync(join(scratch_root!, prefix));

/**
 * Runs a command in a root with the musl tools from native.nix, a source tree
 * at /out and a writable /tmp. Gives undefined if it was killed after `seconds`.
 */
async function sandbox(
  [tools, out, tmp]: [tools: string, out: string[], tmp: string],
  argv: string[],
  seconds: number,
  { cwd = "/out", env, split }: RunOptions,
  stdin?: string,
): Promise<Ran | undefined> {
  const directory = scratch("output-");
  const files = ["stdout", "stderr"].map((name) => join(directory, name)) as [string, string];
  const [stdout, stderr] = files.map((path) => openSync(path, "a")) as [number, number];
  const input = openSync(stdin ?? "/dev/null", "r");
  const child = spawn(
    "bwrap",
    [
      ...["--unshare-all", "--die-with-parent", "--new-session", "--uid", "1000", "--gid", "100"],
      ...["--hostname", "lowland", "--clearenv"],
      ...["--ro-bind", "/nix/store", "/nix/store", "--ro-bind", join(tools, "bin"), "/usr/bin"],
      ...["--ro-bind", join(tools, "sbin"), "/bin"],
      ...["--ro-bind", here("etc"), "/etc", "--proc", "/proc", "--dev", "/dev"],
      ...["--bind", tmp, "/tmp", ...out, "--chdir", cwd],
      ...Object.entries({ ...ENVIRONMENT, ...env }).flatMap(([name, value]) => [
        ...["--setenv", name, value],
      ]),
      ...argv,
    ],
    { stdio: [input, stdout, split ? stderr : stdout] },
  );
  const timer = setTimeout(() => child.kill("SIGKILL"), seconds * 1000);
  const [code] = (await once(child, "close")) as [number | null];
  clearTimeout(timer);
  for (const file of [input, stdout, stderr]) closeSync(file);
  const texts = files.map((path) => readFileSync(path, "utf8")) as [string, string];
  rmSync(directory, { recursive: true });
  return code === null ? undefined : { code, stdout: texts[0], stderr: texts[1] };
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

async function native_side(program: Program): Promise<Side> {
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
    const command = build_command(program, false);
    const box: [string, string[], string] = [tools, ["--bind", partial, "/out"], scratch("build-")];
    const built = await sandbox(box, command, 3600, {
      env: {
        PATH: `${tools}/cc:/usr/bin:/bin`,
        CORES: options.jobs,
        CPPFLAGS: `-I${tools}/include`,
        LDFLAGS: `-static -L${tools}/lib`,
        // GCC 15 defaults to C23, in which `()` means no arguments. Clang defaults to this.
        CFLAGS: "-O2 -std=gnu17",
        NIX_HARDENING_ENABLE: "",
      },
    });
    writeFileSync(join(cache, `${program}-native.log`), built?.stdout ?? "it took an hour");
    if (built?.code !== 0)
      throw new Error(`${program} failed to build\n${built?.stdout.slice(-3000)}`);
    renameSync(partial, source);
  }
  return {
    start: async () => ({ open, stop: async () => {} }),
  };

  function open() {
    const [upper, work, tmp] = ["upper-", "work-", "tmp-"].map(scratch) as [string, string, string];
    const out = ["--overlay-src", source, "--overlay", upper, work, "/out"];
    const box: Box = {
      async run(argv, options = {}) {
        const { argv: command, seconds } = limited(argv, options);
        const ran = await sandbox(
          [tools, out, tmp],
          command,
          seconds,
          options,
          options.stdin?.replace(/^\/out/, source),
        );
        if (!ran) throw new Stalled(`${argv.join(" ")} took ${seconds} s`);
        return ran;
      },
      async read(path) {
        const { code, stdout } = await box.run(["cat", path], { split: true });
        return code === 0 ? stdout : undefined;
      },
    };
    return {
      box,
      discard() {
        for (const path of [upper, work, tmp]) {
          execFileSync("chmod", ["-R", "u+rwx", path]);
          rmSync(path, { recursive: true });
        }
      },
    };
  }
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

// Native tests write to a tmpfs, as a guest's do. It goes away with this process.
if (options.native && !scratch_root) {
  const scratch = join(cache, "scratch");
  mkdirSync(scratch, { recursive: true });
  const { status } = spawnSync(
    "bwrap",
    [
      ...["--die-with-parent", "--dev-bind", "/", "/"],
      ...["--size", String(Number(options.jobs) * 1024 ** 3), "--tmpfs", scratch],
      ...["--setenv", "SUITES_SCRATCH", scratch, process.execPath, ...process.argv.slice(1)],
    ],
    { stdio: "inherit" },
  );
  process.exit(status ?? 1);
}

const where: Where = options.native ? "native" : "lowland";
for (const program of programs) {
  const began = performance.now();
  const side = options.native
    ? await native_side(program)
    : guest_side(await build(system(program)));
  const match = new RegExp(options.match);
  const wanted = (parts: string[]) =>
    parts
      .filter((part) => match.test(part))
      .filter((part) => options.native || !TOO_BIG[program]?.includes(part))
      .filter((_, index) => index % shards === shard - 1);
  const results: Results = new Map();
  const ready = performance.now();
  const parts = await run_suite(program, side, wanted, results);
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
