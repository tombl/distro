// How late does a worker wake from Atomics.wait, beside a busy thread? No guest. usage: wake.mjs <samples>
import { Worker, isMainThread, workerData, parentPort } from "node:worker_threads";
if (isMainThread) {
  const sab = new SharedArrayBuffer(8), n = Number(process.argv[2]);
  const spin = new Worker(new URL(import.meta.url), { workerData: { sab, role: "spin" } });
  const w = new Worker(new URL(import.meta.url), { workerData: { sab, role: "wait", n } });
  w.on("message", (late) => { const c = (t) => late.filter((x) => x > t).length; late.sort((a, b) => a - b);
    console.log(`n=${n} p50 ${late[n >> 1].toFixed(2)} ms; later than the 0.5 ms lead by >1 ms: ${c(1.5)}, >3: ${c(3.5)}, >7: ${c(7.5)}, >12: ${c(12.5)}; worst ${late.at(-1).toFixed(1)}`); process.exit(0); });
} else if (workerData.role === "spin") { let x = 1; for (;;) x = Math.imul(x, 1664525) + 1 | 0; }
else { const a = new Int32Array(workerData.sab), late = []; for (let i = 0; i < workerData.n; i++) { const s = performance.now(); Atomics.wait(a, 0, 0, 9.5); late.push(performance.now() - s - 9.5); } parentPort.postMessage(late); }
