// Shared workloads: the same hot functions, translated in different ways.
// A variant is { name, call(fn, args) -> BigInt result } over one wasm memory
// that holds the program's segments at their own addresses.
import { readFileSync } from "node:fs";
export const MB = 1 << 20;
export const DATA = 16 * MB;            // buffers
export const STACK = 48 * MB;           // guest stack top
export function load_elf(path, memory) {
  const file = readFileSync(path), v = new DataView(file.buffer, file.byteOffset);
  const u8 = new Uint8Array(memory.buffer), syms = {};
  const phoff = Number(v.getBigUint64(32, true)), phn = v.getUint16(56, true);
  for (let i = 0; i < phn; i++) {
    const p = phoff + 56 * i;
    if (v.getUint32(p, true) !== 1) continue;
    const off = Number(v.getBigUint64(p + 8, true)), va = Number(v.getBigUint64(p + 16, true));
    u8.set(file.subarray(off, off + Number(v.getBigUint64(p + 32, true))), va);
  }
  const shoff = Number(v.getBigUint64(40, true)), shn = v.getUint16(60, true);
  const sh = (i) => { const s = shoff + 64 * i; return { type: v.getUint32(s + 4, true), off: Number(v.getBigUint64(s + 24, true)), size: Number(v.getBigUint64(s + 32, true)), link: v.getUint32(s + 40, true) }; };
  for (let i = 0; i < shn; i++) {
    const s = sh(i);
    if (s.type !== 2) continue;
    const str = sh(s.link).off;
    for (let o = s.off; o < s.off + s.size; o += 24) {
      if ((file[o + 4] & 15) !== 2) continue;
      let e = str + v.getUint32(o, true); const b = e; while (file[e]) e++;
      syms[file.toString("latin1", b, e)] = { addr: Number(v.getBigUint64(o + 8, true)), size: Number(v.getBigUint64(o + 16, true)) };
    }
  }
  return syms;
}
let seed = 1; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) >>> 8;
const K = [...Array(64).keys()].map((i) => { // sha256 constants
  let n = 0, p = 2; for (;; p++) { let ok = true; for (let d = 2; d * d <= p; d++) if (p % d === 0) { ok = false; break; } if (ok && n++ === i) break; }
  const c = Math.cbrt(p); return Math.floor((c - Math.floor(c)) * 2 ** 32) >>> 0; });
/** name -> { args, setup(memory), result(memory, ret) -> string }; result only depends on the program's answer. */
export const WORK = {
  crc32: { args: [DATA, 1 << 20, DATA + 2 * MB], setup(m) { seed = 1; const b = new Uint8Array(m.buffer, DATA, 1 << 20); for (let i = 0; i < b.length; i++) b[i] = rnd();
      const t = new Uint32Array(m.buffer, DATA + 2 * MB, 256); for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[i] = c; } }, result: (m, r) => String(BigInt.asUintN(32, r)) },
  sieve: { args: [DATA, 1 << 20], setup() {}, result: (m, r) => String(BigInt.asUintN(32, r)) },
  fib: { args: [27], setup() {}, result: (m, r) => String(BigInt.asUintN(32, r)) },
  isort: { args: [DATA, 3000], setup(m) { seed = 1; const a = new Int32Array(m.buffer, DATA, 3000); for (let i = 0; i < 3000; i++) a[i] = rnd(); }, result: (m) => { const a = new Int32Array(m.buffer, DATA, 3000); for (let i = 1; i < 3000; i++) if (a[i - 1] > a[i]) return "unsorted"; return "sorted"; } },
  matmul: { args: [DATA, DATA + MB, DATA + 2 * MB, 120], setup(m) { for (const o of [MB, 2 * MB]) { const a = new Float64Array(m.buffer, DATA + o, 14400); for (let i = 0; i < a.length; i++) a[i] = (i % 17) * 0.5 + o / MB; } }, result: (m) => String(new Float64Array(m.buffer, DATA, 14400).reduce((a, b) => a + b, 0)) },
  sha256: { reps: 2000, args: [DATA, DATA + 64, DATA + 256], setup(m) { new Uint32Array(m.buffer, DATA, 8).fill(7); new Uint8Array(m.buffer, DATA + 64, 64).fill(3); new Uint32Array(m.buffer, DATA + 256, 64).set(K); }, result: (m) => new Uint32Array(m.buffer, DATA, 8).join() },
  vm: { args: [DATA, 60000], setup(m) { new Uint8Array(m.buffer, DATA, 12).set([0, 1, 2, 3, 4, 5, 2, 1, 0, 4, 3, 6]); }, result: (m, r) => String(BigInt.asUintN(64, r)) },
};
/** Median ms per call for a variant, and its answer (which must equal the native one). */
export function measure(name, memory, call, runs = 25) {
  const w = WORK[name], times = []; let answer;
  for (let i = 0; i < runs; i++) {
    w.setup(memory);
    const t = performance.now(); let r;
    for (let k = 0; k < (w.reps ?? 1); k++) r = call(name, w.args);
    times.push(performance.now() - t);
    answer = w.result(memory, BigInt(r ?? 0));
  }
  times.sort((a, b) => a - b);
  return { ms: times[runs >> 1], answer };
}
