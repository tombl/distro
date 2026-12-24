#!/usr/bin/env node
// SPDX-License-Identifier: MIT

// Runs standard test suites in a guest, and compares the results with
// expected.tsv. README.md says how to read them.
//
//   run.ts [SUITE...] [--match REGEXP] [--quick] [--shard I/N] [--native]
//          [--update] [--out FILE]

import { execFileSync, spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { type BuildResult } from "../../src/build/index.ts";
import {
  blockDevice,
  consoleDevice,
  entropyDevice,
  memoryStorage,
} from "../../src/devices/index.ts";
import { guestAgent, MountFlags } from "../../src/guest/index.ts";
import { mount_overlay } from "../../src/internal/overlay.ts";
import { bootMachine } from "../../src/machine/index.ts";
import { build } from "../build.ts";
import { ABSENT, AREAS } from "./skips.ts";
import { type Suite, SUITES, system } from "./suites.ts";

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    match: { type: "string" },
    native: { type: "boolean", default: false },
    out: { type: "string" },
    /** Leaves out the tests in slow.txt. */
    quick: { type: "boolean", default: false },
    /** Runs one part of N, counted from 1. */
    shard: { type: "string", default: "1/1" },
    update: { type: "boolean", default: false },
    /** A directory with what build.sh and index.sh made, to use instead of building it. */
    programs: { type: "string" },
  },
});
const suites = positionals.length ? (positionals as Suite[]) : SUITES;
for (const suite of suites)
  if (!SUITES.includes(suite)) throw new Error(`no suite ${suite}; there are ${SUITES.join(", ")}`);
const match = new RegExp(options.match ?? "");
const [shard, shards] = options.shard.split("/").map(Number) as [number, number];
if (!(shard >= 1 && shard <= shards)) throw new Error("--shard takes I/N, such as 1/4");

/** The tests that take a guest more than a second, most of it asleep. */
const SLOW = new URL("slow.txt", import.meta.url);
const SLOW_SECONDS = 1;
const slow = new Set((await readFile(SLOW, "utf8")).split("\n").filter(Boolean));

/** Seconds before run.sh kills a test. */
const LIMIT = 30;

/** Tests per machine. A guest's page cache grows until it fills all the memory it may have. */
const BATCH = 100;

export type Status = "pass" | "fail" | "skip";

interface Result {
  status: Status;
  /** Why it isn't a pass. */
  reason: string;
  seconds: number;
  output: string;
}

type Results = Map<string, Result>;

/** A test to run: a line of a list in tests/, after its suite. */
interface Test {
  id: string;
  line: string;
}

/** Why a program didn't compile. */
function compile_result(output: string): Result {
  const missing = [
    ...output.matchAll(
      /(?:undeclared (?:function|identifier) '|undefined symbol: |error: (?=\w+ not defined))(\w+)/g,
    ),
  ].map((found) => found[1]!);
  const errors = output.split("\n").filter((line) => /\berror:/.test(line));
  const reasons = new Set<string>();
  for (const name of missing) {
    const absent = ABSENT.find(([, names]) => names.test(name));
    if (absent) reasons.add(absent[0]);
  }
  const [reason] = reasons;
  return {
    status: reason ? "skip" : "fail",
    reason: reason ?? `does not compile: ${errors[0] ?? output.slice(0, 200)}`,
    seconds: 0,
    output,
  };
}

/** What an exit status means in each suite. */
function judge(id: string, code: number, seconds: number, output: string): Result {
  const result = (status: Status, reason = "") => ({ status, reason, seconds, output });
  if (code > 128)
    return result("fail", seconds >= LIMIT - 0.5 ? "timed out" : `signal ${code - 128}`);
  if (code === 0) return result("pass");
  if (id.startsWith("posix/")) {
    if (code === 4) return result("skip", "unsupported");
    if (code === 5) return result("skip", "untested");
    if (code === 2) return result("fail", "unresolved");
  }
  if (id.startsWith("ltp/") && code === 32) {
    const because = /TCONF\s*:\s*(.*)/.exec(output)?.[1] ?? "TCONF";
    // What forkless-library.patch says when a test wants the parts it leaves out.
    if (/no fork/.test(because)) return result("skip", "needs fork()");
    if (/need shared memory/.test(because)) return result("skip", "needs mmap()");
    return result("skip", because.replace(/^\S+\.c:\d+:\s*/, ""));
  }
  return result("fail", `exit status ${code}`);
}

/** Starts a machine with these tests on run.sh's input. It prints to `output` until stopped. */
type Start = (list: string) => Promise<{
  output: AsyncIterable<string>;
  stop(): Promise<void>;
}>;

async function* decode(output: AsyncIterable<Uint8Array>) {
  const decoder = new TextDecoder();
  for await (const chunk of output) yield decoder.decode(chunk, { stream: true });
}

async function* lines(output: AsyncIterable<string>) {
  let rest = "";
  for await (const chunk of output) {
    const parts = (rest + chunk.replaceAll("\r", "")).split("\n");
    rest = parts.pop()!;
    yield* parts;
  }
}

/** Runs every test, and starts another machine after one that ends or stalls it. */
async function run_all(tests: readonly Test[], start: Start, results: Results) {
  let waiting = [...tests];
  let count = 0;
  while (waiting.length) {
    const batch = waiting.slice(0, BATCH);
    const machine = await start(batch.map(({ line }) => `${line}\n`).join(""));
    let current: string | undefined;
    let began = performance.now();
    let output: string[] = [];
    let stalled = false;
    let timer: NodeJS.Timeout | undefined;
    const pet = () => {
      clearTimeout(timer);
      timer = setTimeout(
        () => {
          stalled = true;
          void machine.stop();
        },
        (LIMIT + 20) * 1000,
      );
    };
    pet();
    try {
      for await (const line of lines(machine.output)) {
        if (line.startsWith("@ start ")) {
          pet();
          current = line.slice(8);
          began = performance.now();
          output = [];
        } else if (line.startsWith("@ end ") && current) {
          const [code, from, to] = line.slice(6).split(" ").map(Number);
          results.set(current, judge(current, code!, to! - from!, output.join("\n")));
          if (++count % 100 === 0) console.error(`${count} of ${tests.length} tests`);
          current = undefined;
        } else if (line === "@ done") break;
        else output.push(line.replace(/^\| /, ""));
      }
    } catch (error) {
      output.push(String(error));
    }
    clearTimeout(timer);
    await machine.stop();
    if (current) {
      results.set(current, {
        status: "fail",
        reason: stalled ? "stalled the machine" : "ended the machine",
        seconds: (performance.now() - began) / 1000,
        output: output.join("\n"),
      });
      console.error(`${current} ${stalled ? "stalled" : "ended"} the machine`);
    }
    const left = waiting.filter(({ id }) => !results.has(id));
    if (left.length === waiting.length)
      throw new Error(`the machine ran nothing\n${output.join("\n")}`);
    waiting = left;
  }
}

/** Reads what index.sh prints: the tests to run, and the results of the others. */
function collect(suite: Suite, index: string, results: Results): Test[] {
  const tests: Test[] = [];
  const errors = new Map<string, string[]>();
  let error: string[] = [];
  for (const line of index.split("\n")) {
    const [kind, name] = line.split(" ", 2) as [string, string];
    const id = `${suite}/${name}`;
    const area = AREAS.find(([, names]) => names.test(id));
    if (area && match.test(id)) {
      results.set(id, { status: "skip", reason: area[0], seconds: 0, output: "" });
      error = [];
      continue;
    }
    if (kind === "|") error.push(line.slice(2));
    else if (kind === "error") errors.set(id, (error = []));
    else if (kind === "compiled" && match.test(id))
      results.set(id, { status: "pass", reason: "", seconds: 0, output: "" });
    else if (kind === "run" && match.test(id))
      tests.push({ id, line: `${suite} ${line.slice(4)}` });
  }
  for (const [id, output] of errors)
    if (match.test(id)) results.set(id, compile_result(output.join("\n")));
  return tests;
}

async function guest_start(root: BuildResult): Promise<Start> {
  const disk = await root.disk();
  return async (list) => {
    const agent = guestAgent();
    const machine = await bootMachine({
      cpus: 4,
      devices: [
        agent,
        entropyDevice(),
        blockDevice(disk),
        blockDevice(memoryStorage(new Uint8Array(320 * 1024 ** 2), { writable: true })),
        // The kernel's messages.
        consoleDevice(
          new ReadableStream(),
          new WritableStream({ write: (chunk) => void process.stderr.write(chunk) }),
        ),
      ],
    });
    const guest = await agent.init(machine);
    await guest.fs.mkdir("/lower");
    await guest.mount("/dev/vda", "/lower", { type: "erofs", flags: MountFlags.RDONLY });
    await mount_overlay(guest, "/system", ["/lower"], "/rw");
    await guest.mount("tmpfs", "/system/tmp", {
      type: "tmpfs",
      data: "mode=1777,size=1g",
    });
    await guest.enterRoot("/system");
    await guest.fs.writeFile("/list", new TextEncoder().encode(list));
    const child = await guest.spawn(["sh", "-c", "hostname lowland; exec sh /run.sh </list"], {
      stdio: ["null", "pipe", "stdout"],
      env: { LIMIT: String(LIMIT), HOME: "/root" },
    });
    child.status.catch(() => {});
    return {
      output: decode(child.stdout),
      stop: () => machine.close(),
    };
  };
}

async function native_start(directory: string): Promise<Start> {
  const program = join(directory, "bin/native");
  return async (list) => {
    const scratch = await mkdtemp(join(tmpdir(), "conformance-"));
    await writeFile(join(scratch, "list"), list);
    const child = spawn(program, [join(scratch, "list")], {
      stdio: ["ignore", "pipe", "inherit"],
      detached: true,
    });
    const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
    child.stdout.setEncoding("latin1");
    return {
      output: child.stdout,
      async stop() {
        if (child.exitCode === null && child.signalCode === null)
          process.kill(-child.pid!, "SIGTERM");
        await closed;
        await rm(scratch, { recursive: true, force: true });
      },
    };
  };
}

/** Lines of expected.tsv: every test that doesn't pass on both sides, unless skips.ts explains it. */
type Side = "native" | "lowland";
interface Expected {
  native: Status;
  /** "flaky" allows anything. */
  lowland: Status | "flaky";
  /** Its cause, from README.md. */
  cause: string;
}

const EXPECTED = new URL("expected.tsv", import.meta.url);
const by_name = ([a]: [string, unknown], [b]: [string, unknown]) => (a < b ? -1 : a > b ? 1 : 0);
const explained = ({ reason }: Result) =>
  [...AREAS, ...ABSENT].some(([explanation]) => explanation === reason);

async function read_expected() {
  const expected = new Map<string, Expected>();
  for (const line of (await readFile(EXPECTED, "utf8")).split("\n")) {
    if (!line || line.startsWith("#")) continue;
    const [test, native, lowland, cause = ""] = line.split("\t") as [
      string,
      Status,
      Status,
      string,
    ];
    expected.set(test, { native, lowland, cause });
  }
  return expected;
}

/** Records this run's results for its side, and keeps the causes. */
async function write_expected(expected: Map<string, Expected>, side: Side, found: Results) {
  for (const [test, result] of found) {
    const row = expected.get(test) ?? { native: "pass", lowland: "pass", cause: "" };
    if (row[side] === "flaky") continue;
    row[side] = result.status;
    if (row.native === "pass" && (row.lowland === "pass" || explained(result)))
      expected.delete(test);
    else expected.set(test, row);
  }
  const rows = [...expected]
    .sort(by_name)
    .map(([test, { native, lowland, cause }]) => `${[test, native, lowland, cause].join("\t")}\n`);
  await writeFile(EXPECTED, `# test\tnative\tlowland\tcause, from README.md\n${rows.join("")}`);
}

/** Whether every result is the expected one. Prints those that aren't. */
function compare(side: Side, found: Results, expected: Map<string, Expected>) {
  let same = true;
  for (const [test, result] of [...found].sort(by_name)) {
    const wanted = expected.get(test)?.[side] ?? "pass";
    if (explained(result) || wanted === result.status || wanted === "flaky") continue;
    same = false;
    console.log(
      `\n${test}: ${result.status} (${result.reason}), expected ${wanted}\n${result.output}`,
    );
  }
  return same;
}

function summarize(suite: Suite, side: Side, found: Results) {
  const count = { pass: 0, fail: 0, skip: 0 };
  let absent = 0;
  let seconds = 0;
  for (const [test, result] of found) {
    if (!test.startsWith(`${suite}/`)) continue;
    if (explained(result)) absent++;
    else count[result.status]++;
    seconds += result.seconds;
  }
  console.log(
    `${side} ${suite}: ${count.pass} pass, ${count.fail} fail, ${count.skip} skip, ` +
      `${absent} not applicable, in ${seconds.toFixed(0)} s`,
  );
}

const results: Record<string, Results> = {};

async function run(
  where: string,
  read: (path: string) => Promise<string>,
  start: () => Promise<Start>,
) {
  const found: Results = new Map();
  const tests: Test[] = [];
  const keep = (wanted: (test: string, index: number) => boolean) => {
    const kept = tests.filter(({ id }, index) => wanted(id, index));
    tests.splice(0, tests.length, ...kept);
  };
  for (const suite of suites) tests.push(...collect(suite, await read(`index/${suite}`), found));
  if (options.quick) keep((test) => !slow.has(test));
  keep((_, index) => index % shards === shard - 1);
  if (tests.length) await run_all(tests, await start(), found);
  results[where] = found;
}

if (options.native) {
  const nix = (...attribute: string[]) =>
    execFileSync(
      "nix",
      [
        ...["build", "--impure", "--no-link", "--print-out-paths"],
        ...["-f", fileURLToPath(new URL("native.nix", import.meta.url)), ...attribute],
        ...["--argstr", "only", suites.join(" ")],
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
    ).trim();
  const root = nix("root");
  await run(
    "native",
    (path) => readFile(join(root, "suites", path), "utf8"),
    () => native_start(nix()),
  );
} else {
  const root = await build(system(suites, options.programs));
  await run(
    "lowland",
    async (path) => (await root.read(`/suites/${path}`)).text(),
    () => guest_start(root),
  );
}

const [[where, found]] = Object.entries(results) as [[Side, Results]];
if (options.out)
  await writeFile(
    options.out,
    JSON.stringify(Object.fromEntries([...found].sort(by_name)), null, 1),
  );

const expected = await read_expected();
if (options.update) {
  await write_expected(expected, where, found);
  if (where === "lowland") {
    for (const [test, { seconds }] of found)
      if (seconds > SLOW_SECONDS) slow.add(test);
      else slow.delete(test);
    await writeFile(
      SLOW,
      [...slow].sort().map((test) => `${test}\n`),
    );
  }
} else {
  for (const suite of suites) summarize(suite, where, found);
  process.exitCode = compare(where, found, expected) ? 0 : 1;
}
process.exit();
