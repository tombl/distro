import { execFileSync } from "node:child_process"; import { med, report } from "./stats.mjs";
const V = ["base", "merge", "lds"], res = Object.fromEntries(V.map((v) => [v, { boot: [], getppid: [], pipe64: [], switch: [] }]));
const here = new URL(".", import.meta.url).pathname, go = (v, ...a) => JSON.parse(execFileSync(process.execPath, [here + "node.mjs", `/tmp/bench/site/${v}`, ...a], { encoding: "utf8" }).trim().split("\n").pop());
for (let i = 0; i < Number(process.argv[2] ?? 9); i++) for (let j = 0; j < 3; j++) { const v = V[(i + j) % 3], r = go(v); if (r.tail) console.log(v, r.tail);
  res[v].boot.push(r.boot); for (const k of ["getppid", "pipe64", "switch"]) res[v][k].push(med(r.out[k])); }
for (let i = 0; i < Number(process.argv[3] ?? 12); i++) for (let j = 0; j < 3; j++) { const v = V[(i + j) % 3]; res[v].boot.push(go(v, "boot").boot); }
report("Node (boot ms, others ns)", res);
