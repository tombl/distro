// ports2.mjs <seconds> <pairs> <ports> <hops> <end|gc> <jitter ms>
import { serve, open, web_process, sleep } from "./lib.mjs";
const [seconds, pairs, n, hops] = process.argv.slice(2, 6).map(Number), [mode, jitter] = process.argv.slice(6);
const s = await serve(), id = `ports2-${process.pid}`, p = await open("webkit", "main", s.url, { HANG_ID: id }), t = Date.now();
await p.page.evaluate(({ pairs, n, hops, mode, jitter, stay }) => {
  globalThis.rounds = 0; let stop = false;
  const ask = (w, m, ports = []) => new Promise((f) => { w.onmessage = (e) => f(e.ports); w.postMessage(m, ports); });
  for (let i = 0; i < pairs; i++) (async () => {
    let a, b;
    for (;;) {
      a ??= new Worker("/x/port-worker2.js"); b ??= new Worker("/x/port-worker2.js");
      let ports = await ask(a, { make: n, stay });
      for (let h = 0; h < hops; h++) ports = await ask(h % 2 ? a : b, { pass: 1 }, [...ports]);
      await ask(hops % 2 ? a : b, { keep: 1 }, [...ports]); ports = null;
      const go = new Int32Array(new SharedArrayBuffer(4)), m = { go, mode, jitter };
      if (mode === "end") { a.postMessage(m); b.postMessage(m); while (Atomics.load(go, 0) < 2) await new Promise((f) => setTimeout(f, 1)); a = b = null; }
      else await Promise.all([ask(a, m), ask(b, m)]);
      globalThis.rounds++;
    }
  })();
}, { pairs, n, hops, mode, jitter: +jitter, stay: !!process.env.STAY });
let rounds = 0, still = 0;
while (Date.now() - t < seconds * 1000) {
  await sleep(1000);
  const now = await Promise.race([p.page.evaluate(() => globalThis.rounds), sleep(5000, "no answer")]);
  if (now === "no answer" || now === rounds) { if (++still >= 6) { console.log(`STUCK after ${rounds} batches in ${Math.round((Date.now() - t) / 1000)} s; page ${now === "no answer" ? "does not answer" : "answers"}; pid ${web_process(id).pid}`, p.errors.slice(0, 3)); await sleep(+(process.env.KEEP ?? 0) * 1000); process.exit(3); } }
  else { rounds = now; still = 0; }
}
console.log(`no hang: ${rounds} batches in ${seconds} s`, p.errors.slice(0, 3)); await p.close(); s.close();
