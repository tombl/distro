// SPDX-License-Identifier: MIT

// One boot in a process of its own, which run.ts starts: `guest.ts TASK`,
// where the task is JSON. Prints its result as the last line.

import { readFile } from "node:fs/promises";
import { setFlagsFromString } from "node:v8";
import { fileStorage, diskStore } from "lowland/node";
import { rootImage } from "lowland/image";
import { build, memoryStore, overlayStore } from "lowland/build";
import { zlib } from "lowland/pkgs";
import { bootShell, bootSystem, guestClient, runDownloads, runHttp, runScript } from "./host.ts";
import type { Sample } from "./host.ts";

export type Task =
  | { kind: "boot"; repeat: number }
  | {
      kind: "guest";
      disk: string;
      cpus: number;
      reps: number;
      names: string[];
      http: boolean;
      /** The origin the page downloads from. */
      origin: string;
      packages: string[];
    }
  | { kind: "build"; store: string; repeat: number };

// Under run.ts --profile, only this isolate names JIT code for perf. It holds
// every module the workers run, and each of them would name the whole kernel
// again, which makes a boot take four times as long.
if (process.execArgv.includes("--perf-basic-prof")) setFlagsFromString("--no-perf-basic-prof");

const task = JSON.parse(process.argv[2]!) as Task;
const wall = () => performance.timeOrigin + performance.now();
const samples: Sample[] = [];
let micro: Record<string, string> = {};
const notes: Record<string, unknown> = {};

if (task.kind === "boot") {
  for (let i = 0; i < task.repeat; i++) {
    const sample = await bootShell(await rootImage());
    // The first boot counts from the start of the process.
    if (i === 0) {
      const start = performance.timeOrigin;
      samples.push({ name: "boot-node-cold", start, ms: sample.start + sample.ms - start });
    } else {
      samples.push({ ...sample, name: "boot-node-warm" });
    }
    notes[`phases${i}`] = sample.phases.map(Math.round);
  }
} else if (task.kind === "guest") {
  const system = await bootSystem(await fileStorage(task.disk), task.cpus, (url) =>
    fetch(task.origin + url.pathname),
  );
  notes.skew = system.skew;
  try {
    if (task.names.length) {
      const script = await readFile(new URL("workloads.sh", import.meta.url), "utf8");
      const result = await runScript(system, script, task.reps, task.names);
      samples.push(...result.samples);
      micro = result.micro;
    }
    if (task.http) {
      samples.push(...(await runDownloads(system, task.packages)));
      const http = await system.serve();
      samples.push(...(await runHttp(guestClient(http))));
    }
  } finally {
    await system.machine.close();
  }
} else {
  // Only the package's own step runs again: its inputs come from the store.
  const store = overlayStore(memoryStore(), diskStore(task.store));
  for (let i = 0; i < task.repeat; i++) {
    const start = wall();
    const env = { BENCH_RUN: `${process.pid}-${i}-${start}` };
    await build(zlib({ env }), {
      store,
      offline: true,
      onProgress(event) {
        if (event.type !== "log")
          (notes[`build${i}`] ??= [] as unknown[]) &&
            (notes[`build${i}`] as unknown[]).push([event.type, Math.round(wall() - start)]);
      },
    });
    samples.push({ name: "build-zlib", start, ms: wall() - start });
  }
}

const monotonic = Number(process.hrtime.bigint()) / 1e6;
console.log(
  JSON.stringify({
    samples,
    micro,
    notes,
    offset: wall() - monotonic,
    rss: process.resourceUsage().maxRSS,
  }),
);
process.exit(0);
