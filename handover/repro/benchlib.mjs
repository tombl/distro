import { disk } from "./scenarios.mjs";
const text = (b) => new TextDecoder().decode(b);
/** One run in a fresh machine with 2 CPUs: { name: number } */
export async function bench(api) {
  const out = {};
  let t = performance.now();
  const guest = api.guestAgent();
  const machine = await api.bootMachine({ cpus: 2, plugins: [guest, disk(api.blockDevice, api.erofs)] });
  out.boot_ms = performance.now() - t;
  const lines = text((await guest.run(["bench"])).stdout).trim().split("\n");
  for (const l of lines) { const [k, v] = l.split(" "); out[k] = Number(v); }
  const timed = async (k, script) => { t = performance.now(); const r = await guest.run(["sh", "-c", script]); if (!r.status.success) throw new Error(k + text(r.stderr)); out[k] = performance.now() - t; };
  await timed("shell30_ms", "i=0; while [ $i -lt 30 ]; do /bin/bench x; i=$((i+1)); done");
  await timed("gzip_ms", "head -c 30000000 /bin/python3 | gzip -1 | gzip -d | sha256sum >/dev/null");
  await timed("python_ms", "python3 -c 'import json,re; d={str(i):[i]*5 for i in range(60000)}; s=json.dumps(d); assert json.loads(s)==d; re.sub(r\"[0-9]+\", lambda m: m[0][::-1], s)'");
  machine.close(); await machine.closed;
  return out;
}
export function summary(runs) { // runs: {main: [..], new: [..]}
  const med = (a) => { a = [...a].sort((x, y) => x - y); return a[a.length >> 1]; };
  for (const k of Object.keys(runs.main[0])) {
    const [a, b] = ["main", "new"].map((v) => runs[v].map((r) => r[k]));
    const f = (x) => x.toFixed(x < 10 ? 2 : x < 100 ? 1 : 0);
    console.log(`${k.padEnd(14)} ${f(med(a)).padStart(8)} [${f(Math.min(...a))}..${f(Math.max(...a))}]`.padEnd(48) + `${f(med(b)).padStart(8)} [${f(Math.min(...b))}..${f(Math.max(...b))}]`.padEnd(30) + `${((med(b) / med(a) - 1) * 100).toFixed(1).padStart(7)} %`);
  }
}
