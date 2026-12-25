// phases.mjs trace.jsonl... : median time between consecutive marks per worker, grouped by the worker's mark sequence.
import { readFileSync } from "node:fs";
for (const f of process.argv.slice(2)) {
  const g = {};
  for (const l of readFileSync(f, "utf8").trim().split("\n")) { const t = JSON.parse(l);
    // the first mark is when the parent asked for the worker; keep only workers spawned that way
    if (!["share", "copy", "exec"].includes(t[0][0])) continue;
    (g[t.map((x) => x[0]).join(">")] ??= []).push(t.map((x) => x[1])); }
  console.log("## " + f.split("/").pop());
  for (const [k, rows] of Object.entries(g).sort((a, b) => b[1].length - a[1].length).filter(([, r]) => r.length >= 30)) {
    const n = k.split(">"), use = rows.slice(-40), med = (v) => v.sort((a, b) => a - b)[v.length >> 1];
    console.log(`${n[0]} worker, n=${use.length}: ` + n.slice(1).map((m, i) => `→${m} ${med(use.map((r) => r[i + 1] - r[i])).toFixed(2)}`).join("  ") + `  | life ${med(use.map((r) => r.at(-1) - r[0])).toFixed(2)} ms`);
  }
}
