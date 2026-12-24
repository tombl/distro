// SPDX-License-Identifier: MIT

// Ranks subsystems by the most a perfect fix could save on the workloads
// (Amdahl's law), from what `run.ts --profile` left in a directory:
//
//   node bench/workloads/rank.ts DIRECTORY
//
// "repeated" is how much faster the average workload would be if the subsystem
// took no time: the geometric mean, so that no long workload dominates. "first"
// is the same for the first run of each in a boot.

import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { median } from "../virtio/stats.ts";

const directory = process.argv[2]!;
const times = new Map<string, number[]>();
for (const line of readFileSync(join(directory, "raw.jsonl"), "utf8").trim().split("\n")) {
  const { side, samples } = JSON.parse(line);
  if (side !== "guest") continue;
  const seen = new Set<string>();
  const again = new Set(
    samples.map(
      ({ name }: { name: string }, i: number) =>
        samples.findIndex((other: { name: string }) => other.name === name) < i && name,
    ),
  );
  for (const { name, ms } of samples)
    if (seen.has(name) || !again.has(name)) times.set(name, [...(times.get(name) ?? []), ms]);
    else seen.add(name);
}
const shares: Record<string, { wall: number; share: Record<string, number> }> = {};
for (const file of globSync("*.shares.json", { cwd: directory }))
  Object.assign(shares, JSON.parse(readFileSync(join(directory, file), "utf8")));

// Starting and ending a process is spread over these, and little else is in
// them where nothing talks to a device.
const PROCESS = "= processes, in all";
const PROCESS_PARTS = [
  "starting workers",
  "exec and process start",
  "exit and wait",
  "other V8 and Node",
  "garbage collection",
  "messages between workers",
  "host libraries",
];
for (const [name, { share }] of Object.entries(shares))
  if (!/^(boot|http|websocket|download)/.test(name))
    share[PROCESS] = PROCESS_PARTS.reduce((sum, part) => sum + (share[part] ?? 0), 0);

const names = Object.keys(shares);
const subsystems = new Set(names.flatMap((name) => Object.keys(shares[name]!.share)));
const rows = [...subsystems].map((subsystem) => {
  const parts = names.map((name) => ({ name, share: shares[name]!.share[subsystem] ?? 0 }));
  const [repeated, first] = [false, true].map((first) => {
    const some = parts.filter(({ name }) => name.endsWith(", first run") === first);
    const log = some.reduce((sum, { share }) => sum - Math.log(1 - Math.min(share, 0.999)), 0);
    return Math.exp(log / Math.max(1, some.length)) - 1;
  }) as [number, number];
  const top = parts
    .filter(({ share }) => share >= 0.03)
    .sort((a, b) => b.share - a.share)
    .slice(0, 8)
    .map(({ name, share }) => {
      const ms = share * (times.has(name) ? median(times.get(name)!) : shares[name]!.wall);
      return `${name} ${(100 * share).toFixed(0)}% (${ms.toFixed(ms < 10 ? 1 : 0)} ms)`;
    });
  return { subsystem, repeated, first, top };
});
console.log("| subsystem | repeated | first | most it could save |\n|---|--:|--:|---|");
for (const { subsystem, repeated, first, top } of rows.sort((a, b) => b.repeated - a.repeated))
  console.log(
    `| ${subsystem} | ${(100 * repeated).toFixed(1)}% | ${(100 * first).toFixed(1)}% | ${top.join(", ")} |`,
  );
