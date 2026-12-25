// B64 is replaced by the runner. Runs in a worker of each engine.
export function bench(mods) {
  const inst = (m, k) => new WebAssembly.Instance(m, { k }).exports;
  const m = Object.fromEntries(Object.entries(mods).map(([k, b]) => [k, new WebAssembly.Module(Uint8Array.from(b))]));
  const clock = performance, origin = performance.timeOrigin;
  const usecCached = () => Math.round((clock.now() + origin) * 200) * 5;
  const usecLive = () => Math.round((clock.now() + clock.timeOrigin) * 200) * 5;
  const v = {
    "main today": inst(m.loop64, { now: () => BigInt(Math.round((performance.now() + performance.timeOrigin) * 200)) * 5000n }),
    "saved object, BigInt": inst(m.loop64, { now: () => BigInt(Math.round((clock.now() + clock.timeOrigin) * 200)) * 5000n }),
    "saved object+origin, BigInt": inst(m.loop64, { now: () => BigInt(Math.round((clock.now() + origin) * 200)) * 5000n }),
    "saved object, double": inst(m.loopf64, { now: usecLive }),
    "saved object+origin, double": inst(m.loopf64, { now: usecCached }),
    "saved object+origin, wasm shim": inst(m.loop64, { now: inst(m.shim, { usec: usecCached }).now }),
    "Date.now, double": inst(m.loopf64, { now: () => Date.now() * 1000 }),
  };
  const N = 200000, out = {};
  for (const k in v) out[k] = [];
  for (let r = 0; r < 12; r++) for (const k in v) {
    const t = clock.now(); v[k].run(N); const ns = (clock.now() - t) * 1e6 / N;
    if (r >= 2) out[k].push(ns);
  }
  const med = (a) => a.sort((x, y) => x - y)[a.length >> 1];
  return Object.fromEntries(Object.entries(out).map(([k, a]) => [k, [med(a), a[0], a.at(-1)].map((x) => +x.toFixed(1))]));
}
