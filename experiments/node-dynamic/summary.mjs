// usage: node summary.mjs results.jsonl BASE OTHER...  Medians, and each round's ratio to BASE.
import { readFileSync } from "node:fs";
const [file, base, ...others] = process.argv.slice(2);
const rows = readFileSync(file, "utf8").trim().split("\n").map(JSON.parse);
const median = (v) => ((v = v.toSorted((a, b) => a - b)), (v[(v.length - 1) >> 1] + v[v.length >> 1]) / 2);
const of = (program, name) => rows.filter((r) => r.program === program && r.name === name).sort((a, b) => a.round - b.round).map((r) => r.value);
for (const name of new Set(rows.map((r) => r.name))) {
  const b = of(base, name);
  const cells = [name, median(b)];
  for (const p of others) {
    const ratios = of(p, name).map((v, i) => v / b[i]);
    cells.push(`${p} ${median(of(p, name))}  x${median(ratios).toFixed(3)} (${Math.min(...ratios).toFixed(3)}-${Math.max(...ratios).toFixed(3)})`);
  }
  console.log(cells.join(" | "));
}
