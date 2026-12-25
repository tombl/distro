import { readFileSync } from "node:fs";
const g = {};
for (const l of readFileSync("/tmp/bench102.jsonl", "utf8").trim().split("\n")) { const r = JSON.parse(l);
  if (r.mode === "rss") { console.log(r.build, "peak", r.rss.toFixed(0), "settled", r.settled.toFixed(0), "external", r.external.toFixed(1), "heap", r.heap.toFixed(1)); continue; }
  for (const x of r.out) { const [n, v] = x.split(" "); if (!n.startsWith("timer")) continue; const c = n.slice(6) / 1000, e = v / 1e6 - c; const k = r.engine + " " + r.build; const s = g[k] ??= { n: 0, ">1ms past the interval": 0, ">3": 0, ">7": 0, ">12": 0, big: [] };
    s.n++; if (e > 1) s[">1ms past the interval"]++; if (e > 3) s[">3"]++, s.big.push((v / 1e6).toFixed(1)); if (e > 7) s[">7"]++; if (e > 12) s[">12"]++; } }
for (const k in g) console.log(k, JSON.stringify(g[k]));
