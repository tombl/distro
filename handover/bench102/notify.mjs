// How late does a sleeping worker see a notify from a busy thread? usage: notify.mjs <samples>
import { Worker, isMainThread, workerData, parentPort } from "node:worker_threads";
const now = () => performance.timeOrigin + performance.now();
if (isMainThread) {
  const sab = new SharedArrayBuffer(16), n = Number(process.argv[2]);
  new Worker(new URL(import.meta.url), { workerData: { sab, role: "spin" } });
  const w = new Worker(new URL(import.meta.url), { workerData: { sab, role: "wait", n } });
  w.on("message", (late) => { const c = (t) => late.filter((x) => x > t).length; late.sort((a, b) => a - b);
    console.log(`n=${n} p50 ${late[n >> 1].toFixed(3)} ms; >1 ms: ${c(1)}, >3: ${c(3)}, >7: ${c(7)}, >12: ${c(12)}; worst ${late.at(-1).toFixed(1)}`); process.exit(0); });
} else { const a = new Int32Array(workerData.sab, 0, 1), t = new Float64Array(workerData.sab, 8, 1);
  if (workerData.role === "spin") for (;;) { const e = now() + 9.5; while (now() < e); t[0] = now(); Atomics.add(a, 0, 1); Atomics.notify(a, 0); }
  const late = []; for (let i = 0; i < workerData.n; i++) { const s = Atomics.load(a, 0); Atomics.wait(a, 0, s); late.push(now() - t[0]); } parentPort.postMessage(late.slice(5).concat(late.slice(0, 5).fill(0))); }
