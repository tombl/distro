import { readFileSync } from "node:fs";
import { load_elf, WORK, measure, DATA, STACK, MB } from "./work.mjs";
export { WORK, measure, DATA, STACK, MB };
// Its product stays in memory between runs, which would hide a wrong one unless it's cleared.
const matmul_setup = WORK.matmul.setup;
WORK.matmul.setup = (m) => { matmul_setup(m); new Float64Array(m.buffer, DATA, 14400).fill(0); };
export const OUT = process.env.OUT ?? "out";
export const HOT = `${OUT}/hot.x64`;
const shadow = new WebAssembly.Memory({ initial: 1024 });
export const syms = load_elf(HOT, shadow);
export const names = Object.keys(WORK).filter((n) => syms[n]);
const lo = Math.min(...names.map((n) => syms[n].addr)), hi = Math.max(...names.map((n) => syms[n].addr + syms[n].size));
export const base = lo & ~4095, size = hi - base;
export const load = (path, extra = {}) => {
  const module = new WebAssembly.Module(readFileSync(path));
  const env = {};
  let x;
  const real = {
    strlen: (p) => { const u = new Uint8Array(x.memory.buffer); let n = 0; while (u[p + n]) n++; return n; },
    memmove: (d, s, n) => (new Uint8Array(x.memory.buffer).copyWithin(d, s, s + n), d),
    sysconf: () => 4096, getpid: () => 1, getuid: () => 0, geteuid: () => 0, getgid: () => 0, getegid: () => 0,
    getenv: () => 0, atexit: () => 0, sigfillset: () => 0, sigemptyset: () => 0, sigprocmask: () => 0, sigaction: () => 0,
    clock_gettime: () => 0, __errno_location: () => 64, sched_getaffinity: () => 0, __sched_cpucount: () => 1, getrlimit: () => 0,
    __wasm_sigsetjmp_prepare: () => 0, setjmp: () => 0, feclearexcept: () => 0, fesetround: () => 0, fegetround: () => 0, fetestexcept: () => 0,
    __multi3: (r, al, ah, bl, bh) => { const v = BigInt.asUintN(128, (BigInt.asUintN(64, al) | (ah << 64n)) * (BigInt.asUintN(64, bl) | (bh << 64n))); const d = new DataView(x.memory.buffer); d.setBigUint64(r, v & 0xffffffffffffffffn, true); d.setBigUint64(r + 8, v >> 64n, true); },
    fma: (a, b, c) => a * b + c, fmaf: (a, b, c) => Math.fround(a * b + c),
  };
  for (const i of WebAssembly.Module.imports(module))
    (env[i.module] ??= {})[i.name] = i.module === "env" && real[i.name] ? real[i.name] : (...a) => { throw new Error(`${i.module}.${i.name}(${a})`); };
  for (const i of WebAssembly.Module.imports(module)) {
    if (i.kind === "memory") env[i.module][i.name] = new WebAssembly.Memory({ initial: 1024, maximum: 16384, shared: true });
    if (i.kind === "tag") env[i.module][i.name] = new WebAssembly.Tag({ parameters: ["i32"] });
    if (i.kind === "function" && i.name.startsWith("pthread_")) env[i.module][i.name] = () => 0;
  }
  const memory = env.env?.memory;
  x = new WebAssembly.Instance(module, env).exports;
  if (memory instanceof WebAssembly.Memory) x = { ...x, memory };
  return x;
};
// Copies between the plain addresses work.mjs uses and Blink's pages.
export const REGIONS = [[0x100000, 16384], [DATA, 4 * MB], [STACK - MB, MB]];
export const copy = (x, into, regions = [[DATA, 4 * MB]]) => {
  for (const [at, n] of regions) for (let p = at; p < at + n; p += 4096) {
    const h = x.host(p), g = new Uint8Array(x.memory.buffer, h, 4096), s = new Uint8Array(shadow.buffer, p, 4096);
    into ? g.set(s) : s.set(g);
  }
};
export const init = (x) => {
  x.setup();
  for (const [at, n] of REGIONS) if (x.map(at, n)) throw new Error("map");
  copy(x, true, REGIONS);
  return x.decode(base, size);
};
export const run = (x, name, runs) => {
  const w = WORK[name], times = [];
  w.setup(shadow); copy(x, true);
  let r, t0 = performance.now();
  for (let i = 0; i < runs; i++) {
    if (i) { w.setup(shadow); copy(x, true); }
    const t = performance.now();
    for (let k = 0; k < (w.reps ?? 1); k++) r = x.call(syms[name].addr, STACK - 64, ...[0, 1, 2, 3].map((j) => BigInt(w.args[j] ?? 0)));
    times.push(performance.now() - t);
  }
  copy(x, false);
  times.sort((a, b) => a - b);
  return { ms: times[runs >> 1], answer: w.result(shadow, r), steps: x.steps() / BigInt(runs) };
};
export { shadow };
