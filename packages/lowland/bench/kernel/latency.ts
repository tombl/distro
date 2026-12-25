// SPDX-License-Identifier: MIT
//
// Times the cheapest system call, which is mostly the transition into the
// kernel, and copying a process, which grows with its memory. Prints the median
// of several rounds after a warm-up.
//
//   taskset -c 0,2 node bench/kernel/latency.ts
//
// The build seed must be in the default store. Timing on a busy machine is
// noise, so this is not a test.

import { build, exec, host, tree } from "../../src/build/index.ts";
import { consoleDevice } from "../../src/devices/index.ts";
import { bootMachine } from "../../src/machine/index.ts";
import { diskStore } from "../../src/node/index.ts";
import { lib } from "../../src/pkgs/index.ts";

const init = exec({
  label: "latency.c",
  root: tree({ "/": lib.seed, "/latency.c": host(new URL("latency.c", import.meta.url)) }),
  env: lib.BUILD_ENV,
  argv: ["cc", "-O2", "-Wall", "-Wextra", "-Werror", "-o", "/out", "/latency.c"],
});
const archive = await build(lib.cpio(tree({ "/init": init })), { store: diskStore() });

let text = "";
const decoder = new TextDecoder();
await using machine = await bootMachine({
  cpus: 1,
  args: ["quiet"],
  initramfs: [new Uint8Array(await (await archive.read()).arrayBuffer())],
  devices: [
    consoleDevice(
      null,
      new WritableStream({ write: (chunk) => void (text += decoder.decode(chunk)) }),
    ),
  ],
});
const exit = await machine.exited;
if (exit.reason !== "poweroff") throw new Error(`the machine ended: ${exit.reason}\n${text}`);

const results = new Map<string, { unit: string; values: number[] }>();
for (const line of text.trim().split(/\r?\n/)) {
  const match = /^(\S+) ([\d.]+) (ns|us)$/.exec(line);
  if (!match) throw new Error(`the guest printed: ${line}`);
  const [, name, value, unit] = match as unknown as [string, string, string, string];
  if (!results.has(name)) results.set(name, { unit, values: [] });
  results.get(name)!.values.push(Number(value));
}
for (const [name, { unit, values }] of results) {
  const measured = values.slice(1).sort((a, b) => a - b);
  const median = measured[Math.floor(measured.length / 2)]!;
  console.log(`${name.padEnd(24)} ${median.toFixed(2).padStart(10)} ${unit}`);
}
