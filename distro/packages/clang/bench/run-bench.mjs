#!/usr/bin/env node
// Host side of the compiler benchmark: boots a Lowland machine from a root
// disk carrying guest-bench.sh as /init and measures every step the guest
// brackets with ::bench::begin/end. For each step it reports wall time, the
// host process's CPU time (all kernel and user workers together), and the
// host's peak RSS while the step ran.
//
// usage: run-bench.mjs [--cpus N] [--steps "version hello ..."] [--json out]
//          <lowland machine dist/machine/index.js> <initramfs> <disk>

import { closeSync, fstatSync, fsyncSync, openSync, readFileSync, readSync, writeFileSync, writeSync } from "node:fs";
import { pathToFileURL } from "node:url";

let cpus = 1;
let steps = "version hello sqlite-O0 sqlite-O2 zlib";
let jsonPath;
const positional = [];
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--cpus") cpus = Number(args[++i]);
  else if (args[i] === "--steps") steps = args[++i];
  else if (args[i] === "--json") jsonPath = args[++i];
  else positional.push(args[i]);
}
const [kernelPath, initramfsPath, diskPath] = positional;

const { blockDevice, bootConsole, bootMachine, consoleDevice, entropyDevice } = await import(
  pathToFileURL(kernelPath).href
);

const now = () => performance.timeOrigin + performance.now();
let rssPeak = 0;
const sampler = setInterval(() => {
  rssPeak = Math.max(rssPeak, process.memoryUsage.rss());
}, 20);

const results = [];
let current = null;
let resolveDone;
const done = new Promise((resolve) => (resolveDone = resolve));
const input = new TransformStream();
const inputWriter = input.writable.getWriter();
let lineBuffer = "";

function consumeLine(line) {
  if (line === "::bench::steps") {
    void inputWriter.write(new TextEncoder().encode(`${steps}\n`));
  } else if (line.startsWith("::bench::begin ")) {
    rssPeak = process.memoryUsage.rss();
    current = { name: line.slice(15), start: now(), cpu: process.cpuUsage() };
  } else if (line.startsWith("::bench::end ") && current) {
    const end = now();
    const cpu = process.cpuUsage(current.cpu);
    rssPeak = Math.max(rssPeak, process.memoryUsage.rss());
    results.push({
      name: current.name,
      start: current.start,
      end,
      wall_s: (end - current.start) / 1000,
      cpu_s: (cpu.user + cpu.system) / 1e6,
      cpu_user_s: cpu.user / 1e6,
      cpu_sys_s: cpu.system / 1e6,
      host_rss_peak_mb: rssPeak / 2 ** 20,
      status: Number(line.split(" ")[2]),
    });
    current = null;
  } else if (line === "::vm-test::pass") {
    resolveDone({ passed: true });
  } else if (line.startsWith("::vm-test::fail")) {
    resolveDone({ passed: false, reason: line });
  } else if (line.includes("Kernel panic")) {
    resolveDone({ passed: false, reason: line });
  }
}

function output() {
  const decoder = new TextDecoder();
  return new WritableStream({
    write(chunk) {
      process.stdout.write(chunk);
      lineBuffer += decoder.decode(chunk, { stream: true });
      let newline;
      while ((newline = lineBuffer.indexOf("\n")) >= 0) {
        consumeLine(lineBuffer.slice(0, newline).replace(/\r$/, ""));
        lineBuffer = lineBuffer.slice(newline + 1);
      }
    },
  });
}

const disk = openSync(diskPath, "r+");
const bootStart = now();
const machine = await bootMachine({
  cpus,
  plugins: [
    { configure: (setup) => setup.initramfs.add(readFileSync(initramfsPath)) },
    bootConsole(output()),
    consoleDevice(input.readable, output()),
    entropyDevice(),
    blockDevice({
      capacity: fstatSync(disk).size,
      read: async (offset, data) => {
        let read = 0;
        while (read < data.length) {
          const n = readSync(disk, data, read, data.length - read, offset + read);
          if (n === 0) break;
          read += n;
        }
        return read;
      },
      write: async (offset, data) => {
        let written = 0;
        while (written < data.length) {
          written += writeSync(disk, data, written, data.length - written, offset + written);
        }
        return written;
      },
      flush: async () => fsyncSync(disk),
    }),
  ],
});
void machine.exited.then((exit) =>
  resolveDone({
    passed: false,
    reason: exit.reason === "crash" ? `machine failed: ${exit.error}` : `machine exited (${exit.reason})`,
  }),
);

const outcome = await done;
clearInterval(sampler);
machine.kill();
closeSync(disk);

console.log("\n=== results ===");
console.table(
  results.map((r) => ({
    step: r.name,
    wall_s: r.wall_s.toFixed(3),
    cpu_s: r.cpu_s.toFixed(3),
    rss_mb: r.host_rss_peak_mb.toFixed(0),
  })),
);
console.log(`boot+total wall ${((now() - bootStart) / 1000).toFixed(1)}s, process maxRSS ${(process.resourceUsage().maxRSS / 1024).toFixed(0)} MiB`);
if (jsonPath) writeFileSync(jsonPath, JSON.stringify({ cpus, steps, outcome, results }, null, 2));
if (!outcome.passed) {
  console.error(`bench failed: ${outcome.reason}`);
  process.exitCode = 1;
}
process.exit();
