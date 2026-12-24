#!/usr/bin/env node
// Aggregates the .cpuprofile files node --cpu-prof writes for the main thread
// and every worker: self time by function and by origin (each wasm module,
// JS, V8 internals). usage: analyze-prof.mjs <dir> [top] [filter-substring]
import { readdirSync, readFileSync } from "node:fs";

const [dir, topArg = "40", filter] = process.argv.slice(2);
const top = Number(topArg);
const byFunction = new Map();
const byOrigin = new Map();
let total = 0;

function origin(frame) {
  if (frame.url.startsWith("wasm://")) return frame.url;
  if (frame.url) return "js";
  return `(${frame.functionName || "anonymous"})`;
}

for (const file of readdirSync(dir).filter((f) => f.endsWith(".cpuprofile"))) {
  const profile = JSON.parse(readFileSync(`${dir}/${file}`, "utf8"));
  const nodes = new Map(profile.nodes.map((n) => [n.id, n]));
  const self = new Map();
  for (let i = 0; i < profile.samples.length; i++) {
    const delta = profile.timeDeltas[i + 1] ?? 0;
    self.set(profile.samples[i], (self.get(profile.samples[i]) ?? 0) + delta);
  }
  for (const [id, us] of self) {
    const { callFrame } = nodes.get(id);
    // Idle, and kernel frames that block in Atomics.wait (a sleeping CPU or
    // task), which the sampler attributes to the waiting function.
    if (["(idle)", "(program)", "__switch_to", "arch_cpu_idle", "cpu_relax"].includes(callFrame.functionName)) continue;
    const o = origin(callFrame);
    const key = `${o === "js" ? `js:${callFrame.url.split("/").pop()}` : o.startsWith("wasm") ? o.slice(12, 20) : o} ${callFrame.functionName}`;
    if (filter && !key.includes(filter)) continue;
    byFunction.set(key, (byFunction.get(key) ?? 0) + us);
    byOrigin.set(o, (byOrigin.get(o) ?? 0) + us);
    total += us;
  }
}

const ms = (us) => (us / 1000).toFixed(0).padStart(7);
const pct = (us) => ((100 * us) / total).toFixed(1).padStart(5);
console.log(`total sampled (non-idle) ${ms(total)} ms`);
console.log("\nby origin:");
for (const [o, us] of [...byOrigin].sort((a, b) => b[1] - a[1]).slice(0, 15)) console.log(`${ms(us)} ${pct(us)}%  ${o}`);
console.log("\nby function:");
for (const [f, us] of [...byFunction].sort((a, b) => b[1] - a[1]).slice(0, top)) console.log(`${ms(us)} ${pct(us)}%  ${f}`);
