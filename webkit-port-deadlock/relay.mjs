// relay.mjs <kind> <page|port> <count> [pressure MB per relay]: no guest. A worker makes an object and sends it to a
// second worker, through the page or over a port. Both workers end. What does the page still hold?
import { serve, open, web_process, sleep } from "./lib.mjs";
const [kind, via, count, pressure = 0] = process.argv.slice(2);
const s = await serve(), id = `relay-${process.pid}`;
const p = await open("webkit", "main", s.url, { HANG_ID: id });
const before = web_process(id);
const run = (n) => p.page.evaluate(async ({ kind, via, n, pressure }) => {
  const bytes = kind === "module" ? (globalThis.b ??= await (await fetch("/main/vmlinux.wasm")).arrayBuffer()) : null;
  const next = (w) => new Promise((f, r) => { w.onmessage = (e) => f(e.data); w.onerror = (e) => r(new Error(e.message)); w.onmessageerror = () => r(new Error("messageerror")); });
  for (let i = 0; i < n; i++) {
    const a = new Worker("/x/relay-worker.js"), b = new Worker("/x/relay-worker.js");
    const sent = next(a); a.postMessage({ make: true, kind, via, mb: 8, bytes });
    const m = await sent, got = next(b); b.postMessage(m, m.port ? [m.port] : []);
    await got; a.terminate(); b.terminate();
    if (pressure) for (let k = 0; k < pressure; k += 4) new ArrayBuffer(4 * 2 ** 20).transfer(0);
  }
}, { kind, via, n, pressure: +pressure });
await run(+count); await sleep(3000); const mid = web_process(id); await sleep(12000); const late = web_process(id);
console.log(`${kind} via ${via} x${count} pressure ${pressure}: anon ${before.rss} -> ${mid.rss} MB, 12 s later ${late.rss} MB; address space ${before.vsz} -> ${late.vsz} GB`, p.errors.slice(0, 3));
await p.close(); s.close();
