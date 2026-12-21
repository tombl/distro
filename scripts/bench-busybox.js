// SPDX-License-Identifier: MIT
// nix develop .#sdk -c sh -c '$CC -O2 scripts/bench-busybox.c -o /tmp/timer'
// node scripts/bench-busybox.js "$(nix build --no-link --print-out-paths .#kernel)/dist/index.js" \
//   "$(nix build --no-link --print-out-paths .#busybox)/bin/busybox" /tmp/timer > stock.json
// To compare buffered and mapped SQLite scans append --sqlite /path/to/sqlite3 sqlite mmap.
// Append --grep /path/to/grep gnu gnu8 for one and eight passes per GNU grep exec.
// GNU grep has no live ancestor in the harness. Compare gnu8 to gnu to see
// what repeated scans in the same process cost after exec.
// For ripgrep pass --rg /path/to/rg fixed-read fixed-mmap regex-read regex-mmap.
// Use --clang /path/to/clang --input sqlite3.i parse to isolate the frontend.
// Supply the guest driver defaults with --config wasm32-unknown-linux-musl.cfg.
// For compile also pass --reference sqlite3.o from the matching SDK, built
// with $CC -O2 -c sqlite3.i. The guest checks every output byte after timing.
// For Linux perf stat --delay=-1 --control=fifo:PATH pass --perf-fifo PATH
// with one workload and at least one warmup. Counters cover the remaining
// commands including Worker creation and validation between iterations.
// Supply the corresponding host, BusyBox and timer for each build under test.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";

const commands = ["true", "grep", "wc", "sort", "gunzip", "pipe"];
const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    "perf-fifo": { type: "string" },
    grep: { type: "string" },
    rg: { type: "string" },
    clang: { type: "string" },
    config: { type: "string" },
    input: { type: "string" },
    reference: { type: "string" },
    sqlite: { type: "string" },
    browser: { type: "string" },
    boots: { type: "string", default: "3" },
    warmup: { type: "string", default: "3" },
    samples: { type: "string", default: "10" },
    cpus: { type: "string", default: "1" },
  },
});
const [host, busyboxPath, timerPath, ...selected] = positionals;
assert(timerPath, "expected HOST/index.js BUSYBOX TIMER [workload ...]");
if (values.rg) commands.push("fixed-read", "fixed-mmap", "regex-read", "regex-mmap");
assert.equal(!!values.clang, !!values.input, "supply --clang and --input together");
if (values.config) assert(values.clang, "--config needs --clang");
if (values.clang) commands.push("parse");
if (values.reference) {
  assert(values.clang, "--reference needs --clang");
  commands.push("compile");
}
if (values.grep) commands.push("gnu", "gnu8");
if (values.sqlite) commands.push("sqlite", "mmap");
const names = selected.length ? selected : commands;
assert.equal(new Set(names).size, names.length);
for (const name of names) assert(commands.includes(name), `unknown workload ${name}`);
for (const [key, value] of Object.entries(values)) {
  if (!["boots", "samples", "cpus", "warmup"].includes(key)) continue;
  assert(Number.isSafeInteger(+value) && +value >= (key === "warmup" ? 0 : 1), key);
}
const iterations = +values.warmup + +values.samples;
const fifo = values["perf-fifo"];
if (fifo) {
  assert(
    !values.browser && names.length === 1 && +values.warmup > 0,
    "perf needs a single Node workload and warmup",
  );
}
const hostURL = pathToFileURL(host);
const busybox = readFileSync(busyboxPath);
const timer = readFileSync(timerPath);
const grep = values.grep && readFileSync(values.grep);
const rg = values.rg && readFileSync(values.rg);
const config = values.config && readFileSync(values.config);
const clang = values.clang && readFileSync(values.clang);
const input = values.input && readFileSync(values.input);
const reference = values.reference && readFileSync(values.reference);
if (input) assert(input.length, "empty preprocessed input");
if (reference) assert(reference.length, "empty reference object");
const sqlite = values.sqlite && readFileSync(values.sqlite);

function fixture() {
  // 512 fixed-length access log lines per page. The guest writes 1024 copies
  // before timing, making a resident 64 MiB file with one match in 16.
  let seed = "";
  for (let i = 0; i < 512; i++) {
    const path = i % 16 === 0 ? "search" : "index.html";
    seed +=
      `192.168.0.${i % 256} - - [01/Jan/2026:00:00:00 +0000] "GET /${path} HTTP/1.1" 200 125`.padEnd(
        127,
      ) + "\n";
  }
  assert.equal(seed.length, 65536);
  const rows = Array.from(
    { length: 32768 },
    (_, i) =>
      `${String(i).padStart(5, "0")} entry ${(i * 1664525 + 1013904223) >>> 0}`.padEnd(31) + "\n",
  );
  const shuffled = rows.map((_, i) => rows[(i * 13573) % rows.length]).join("");
  const runTimer = `/timer ${iterations} ${names.join(" ")}`;
  // Give the timer a live SQLite ancestor, just as /init is a BusyBox
  // ancestor. Database creation and the initial exec run outside the timer.
  const start = sqlite
    ? `
/busybox mkdir -p /bin /tmp
/busybox ln -s /busybox /bin/sh
/sqlite3 -batch -bail /db '
  CREATE TABLE t(id INTEGER PRIMARY KEY, payload BLOB);
  WITH RECURSIVE series(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM series WHERE i<65536)
  INSERT INTO t SELECT i, zeroblob(160) FROM series;
' '.shell ${runTimer}'`
    : runTimer;
  const setup = clang ? "/busybox mkdir -p /tmp /proc\n/busybox mount -t proc proc /proc\n" : "";
  const files = {
    // PID 1 retains a live instance of the executable throughout. A fresh
    // exec still pays the production host's read, cache and compile costs.
    init: `#!/busybox sh\n${setup}${start}\necho BENCH error timer exited\nwhile :; do :; done\n`,
    busybox,
    timer,
    seed,
    shuffled,
    sorted: rows.join(""),
    "shuffled.gz": gzipSync(shuffled),
    matches: "32768\n",
    lines: "524288 /log\n",
    empty: "",
  };
  if (rg) files.rg = rg;
  if (clang) {
    files.clang = clang;
    if (config) files["wasm32-unknown-linux-musl.cfg"] = config;
    files["sqlite3.i"] = input;
    if (reference) files["reference.o"] = reference;
  }
  if (grep) {
    files.grep = grep;
    files.many = files.matches.repeat(8);
  }
  if (sqlite) {
    files.sqlite3 = sqlite;
    files.result = "65536|2147516416|10485760\n";
    files.mapped = "16777216\n" + files.result;
  }
  const cwd = mkdtempSync(join(tmpdir(), "lowland-bench-"));
  try {
    for (const [name, data] of Object.entries(files)) {
      const path = join(cwd, name);
      writeFileSync(path, data, { mode: 0o755 });
      utimesSync(path, 0, 0);
    }
    return execFileSync("cpio", ["--quiet", "--reproducible", "--owner=0:0", "-oH", "newc"], {
      cwd,
      input: Object.keys(files).join("\n") + "\n",
      maxBuffer:
        64 * 1024 * 1024 + (clang?.length ?? 0) + (input?.length ?? 0) + (reference?.length ?? 0),
    });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

const initcpio = fixture();

// Also runs inside the browser using Playwright's page.evaluate.
async function run({ host, initcpio, names, cpus, count }) {
  const { bootMachine, bootConsole, consoleDevice, entropyDevice } = await import(host);
  initcpio ??= new Uint8Array(await (await fetch("/boot.cpio")).arrayBuffer());
  let machine,
    done = false,
    failed;
  const spawnMs = {};
  const times = Object.fromEntries(names.map((name) => [name, []]));
  function output() {
    let pending = "";
    return new WritableStream({
      write(chunk) {
        pending += new TextDecoder().decode(chunk);
        const lines = pending.split(/\r?\n/);
        pending = lines.pop();
        for (const line of lines) {
          const hit = /^BENCH result (\d+) ([\w-]+) (\d+)(?: (\d+))?$/.exec(line);
          if (hit) {
            const [, round, name, ns, spawn] = hit;
            if (times[name]?.length !== +round || +ns <= 0) {
              failed = new Error(`invalid result ${line}`);
              machine.close();
              return;
            }
            times[name].push(+ns / 1e6);
            if (spawn !== undefined) (spawnMs[name] ??= []).push(+spawn / 1e6);
            count?.(+round + 1);
          } else if (line === "BENCH done") {
            done = true;
            machine.close();
          } else if (line.startsWith("BENCH error")) {
            failed = new Error(line);
            machine.close();
          } else if (line) console.error(line);
        }
      },
    });
  }
  machine = await bootMachine({
    cpus,
    initcpio,
    args: ["quiet"],
    plugins: [bootConsole(output()), consoleDevice(null, output()), entropyDevice()],
  });
  const timeout = setTimeout(
    () => {
      failed = new Error("benchmark timed out");
      machine.close();
    },
    names.includes("compile") ? 1800000 : 300000,
  );
  try {
    await machine.closed;
  } finally {
    clearTimeout(timeout);
  }
  if (failed) throw failed;
  if (!done) throw new Error("guest exited before completing the benchmark");
  return { times, spawnMs, machineBytes: machine.memory.buffer.byteLength };
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}
const boots = [];
const browser = values.browser
  ? await (
      await import("../packages/browser-tests/bench.js")
    ).openBrowser(values.browser, hostURL, initcpio)
  : null;
try {
  for (let i = 0; i < +values.boots; i++) {
    const args = { names, cpus: +values.cpus };
    const result = browser
      ? await browser.page.evaluate(run, { ...args, host: "/dist/index.js" })
      : await run({
          ...args,
          host: hostURL.href,
          initcpio,
          count: !fifo
            ? undefined
            : (n) => {
                if (n === +values.warmup) writeFileSync(fifo, "enable\n");
                if (n === iterations) writeFileSync(fifo, "disable\n");
              },
        });
    for (const name of names) assert.equal(result.times[name].length, iterations, name);
    for (const name of names)
      if (name === "parse" || name === "compile")
        assert.equal(result.spawnMs[name]?.length, iterations, name);
    boots.push(result);
    console.error(`boot ${i + 1}/${values.boots} done`);
  }
} finally {
  await browser?.close();
}
const ms = {};
for (const name of names) {
  const sorted = boots.flatMap((b) => b.times[name].slice(+values.warmup)).sort((a, b) => a - b);
  const p = (q) => sorted[Math.ceil(q * sorted.length) - 1];
  ms[name] = { n: sorted.length, min: sorted[0], p50: p(0.5), p90: p(0.9), max: sorted.at(-1) };
}
console.error(ms);
console.log(
  JSON.stringify(
    {
      engine: browser?.version ?? `Node ${process.version} (V8 ${process.versions.v8})`,
      cpu: cpus()[0].model,
      host,
      kernel: sha256(readFileSync(new URL("../vmlinux.wasm", hostURL))),
      busybox: sha256(busybox),
      timer: sha256(timer),
      grep: grep && sha256(grep),
      rg: rg && sha256(rg),
      clang: clang && sha256(clang),
      config: config && sha256(config),
      input: input && sha256(input),
      reference: reference && sha256(reference),
      sqlite: sqlite && sha256(sqlite),
      initcpio: sha256(initcpio),
      values,
      ms,
      boots,
    },
    null,
    2,
  ),
);
