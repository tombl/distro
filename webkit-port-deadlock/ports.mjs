// ports.mjs <seconds> <pairs> <ports per batch> <relay|direct>: how soon does WebKit deadlock when both copies of a port are collected at once?
import { serve, open, web_process, sleep } from "./lib.mjs";
const [seconds, pairs, n] = process.argv.slice(2).map(Number);
const s = await serve(), id = `ports-${process.pid}`, p = await open("webkit", "main", s.url, { HANG_ID: id }), t = Date.now();
await p.page.evaluate(({ pairs, n }) => {
  globalThis.rounds = 0;
  for (let i = 0; i < pairs; i++) (async () => {
    const a = new Worker("/x/port-worker.js"), b = new Worker("/x/port-worker.js"), go = new Int32Array(new SharedArrayBuffer(8));
    const collected = (w) => new Promise((f) => w.addEventListener("message", function l(e) { if (e.data === "collected") { w.removeEventListener("message", l); f(); } }));
    for (let round = 1; ; round++) {
      const done = [collected(a), collected(b)];
      const ports = await new Promise((f) => { a.addEventListener("message", (e) => f(e.ports), { once: true }); a.postMessage({ role: "from", go, round, n }); });
      b.postMessage({ role: "to", go, round, n }, ports);
      await Promise.all(done); globalThis.rounds++;
    }
  })();
}, { pairs, n });
let rounds = 0, still = 0;
while (Date.now() - t < seconds * 1000) {
  await sleep(1000);
  const now = await Promise.race([p.page.evaluate(() => globalThis.rounds), sleep(5000, "no answer")]);
  if (now === "no answer" || now === rounds) { if (++still >= 10) { console.log(`STUCK after ${rounds} batches of ${n} in ${Math.round((Date.now() - t) / 1000)} s; page ${now === "no answer" ? "does not answer" : "answers"}; pid ${web_process(id).pid}`); await sleep(+(process.env.KEEP ?? 0) * 1000); process.exit(3); } }
  else { rounds = now; still = 0; }
}
console.log(`no hang: ${rounds} batches of ${n} in ${seconds} s`, p.errors.slice(0, 3)); await p.close(); s.close();
