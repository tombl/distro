// memory.mjs <side> <rounds> <script name>: what the page keeps after each round of programs.
import { serve, open, web_process, sleep } from "./lib.mjs";
const [side, rounds, name] = process.argv.slice(2);
const scripts = {
  vfork: "i=0; while [ $i -lt 100 ]; do ls / >/dev/null || exit 1; i=$((i+1)); done",
  // 100 shells that each fork: every one's own memory is sent along.
  fork: "i=0; while [ $i -lt 100 ]; do sh -c '(:); :' || exit 1; i=$((i+1)); done",
  // The same, with 16 MB in each shell before it forks.
  big: "i=0; while [ $i -lt 30 ]; do sh -c 'a=0123456789abcdef; for n in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do a=$a$a; done; (:); :' || exit 1; i=$((i+1)); done",
};
const s = await serve(), id = `${side}-${name}-${process.pid}`;
const p = await open("webkit", side, s.url, { HANG_ID: id });
const show = (l, x = "") => { const w = web_process(id); console.log(`${side} ${name} ${l}: anon ${w.rss} MB, address space ${w.vsz} GB, threads ${w.threads} ${x}`); };
await p.call("open", 4); show("booted");
for (let i = 1; i <= +rounds; i++) { const r = await p.call("sh", scripts[name]); show(`round ${i}`, `${Math.round(r.ms)} ms code ${r.code} ${r.stderr.slice(0, 200)}`); }
for (const t of [5, 10, 15]) { await sleep(5000); show(`idle ${t} s`); }
await p.call("close"); await sleep(3000); show("closed");
console.log("errors", p.errors.slice(0, 5)); await p.close(); s.close();
