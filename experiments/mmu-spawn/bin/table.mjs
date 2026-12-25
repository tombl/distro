// table.mjs [--cold] raw.jsonl... : P50/P90/n per workload and arm. Values in ms. Nearest-rank.
import { readFileSync } from "node:fs";
const a = process.argv.slice(2), cold = a[0] === "--cold"; if (cold) a.shift();
const d = {}, arms = [], hashes = {}, procs = {};
for (const f of a) for (const l of readFileSync(f, "utf8").trim().split("\n")) {
  const r = JSON.parse(l); if (!arms.includes(r.arm)) arms.push(r.arm);
  if (!r.ok) console.log(`FAILED ${r.arm} round ${r.round}: ${String(r.failed).slice(0, 160)}`);
  for (const x of r.lines) { const p = x.split(" ");
    if ((+p[1] === 0) !== cold) continue;
    const v = p[0] === "MICRO" ? +p[3] / 1e6 : +p[3] / 1e6, n = p[2];
    if (p[0] === "MACRO") { if (p[4] !== "ok") console.log("BAD", r.arm, x); (hashes[n] ??= new Set()).add(p[5]); ((procs[n] ??= {})[r.arm] ??= new Set()).add(p[7]); }
    ((d[n] ??= {})[r.arm] ??= []).push(v); } }
const q = (v, p) => [...v].sort((x, y) => x - y)[Math.max(0, Math.ceil(p * v.length) - 1)];
const f = (v) => v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2);
console.log(`| ms, P50 / P90 (n) | ${arms.join(" | ")} |\n|---|${arms.map(() => "---:|").join("")}`);
for (const n in d) console.log(`| ${n} | ${arms.map((m) => d[n][m] ? `${f(q(d[n][m], .5))} / ${f(q(d[n][m], .9))} (${d[n][m].length})` : "–").join(" | ")} |`);
for (const n in hashes) console.log(n, "output hashes", [...hashes[n]].join(","), "processes", JSON.stringify(Object.fromEntries(Object.entries(procs[n]).map(([k, s]) => [k, [...s].join("/")]))));
