// Medians over boots. Each boot gives its own median (timers: median, p90, max).
import { readFileSync } from "node:fs";
const rows = readFileSync(process.argv[2] ?? "/tmp/bench102.jsonl", "utf8").trim().split("\n").map((l) => JSON.parse(l));
const q = (a, p) => { const s = [...a].sort((x, y) => x - y); return p === 0.5 && s.length % 2 === 0 ? (s[s.length / 2 - 1] + s[s.length / 2]) / 2 : s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
const cells = {};
for (const r of rows) { const g = {}; for (const x of r.out) { const [n, v] = x.split(" "); (g[n] ??= []).push(+v); }
  if (r.mode === "all") g.boot = [r.boot * 1e6]; if (r.mode === "rss") { g.rss = [r.rss]; }
  for (const n in g) ((cells[r.engine] ??= {})[n] ??= { base: [], new: [] })[r.build].push(n.startsWith("timer") ? [q(g[n], .5), q(g[n], .9), Math.max(...g[n])] : q(g[n], .5)); }
const f = (v) => v >= 1e9 ? (v / 1e9).toFixed(2) + " s" : v >= 1e7 ? (v / 1e6).toFixed(0) + " ms" : v >= 1e6 ? (v / 1e6).toFixed(1) + " ms" : v >= 1e4 ? (v / 1e3).toFixed(0) + " µs" : v.toFixed(v < 1000 ? 0 : 0) + " ns";
for (const e in cells) for (const n in cells[e]) { const c = cells[e][n], out = [];
  for (const b of ["base", "new"]) out.push(n.startsWith("timer") ? [q(c[b].map((x) => x[0]), .5), q(c[b].map((x) => x[1]), .5), Math.max(...c[b].map((x) => x[2]))].map((v) => (v / 1e6).toFixed(2)).join(" / ")
    : n === "rss" ? `${q(c[b], .5).toFixed(0)} MB [${Math.min(...c[b]).toFixed(0)}–${Math.max(...c[b]).toFixed(0)}]` : n === "ns-per-spin" ? q(c[b], .5).toFixed(3) : `${f(q(c[b], .5))} [${f(Math.min(...c[b]))}–${f(Math.max(...c[b]))}]`);
  console.log(`| ${e} | ${n} | ${out.join(" | ")} | ${c.base.length}/${c.new.length} |`); }
