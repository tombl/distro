// usage: node pyab.mjs <root>: python workload times inside one machine
import { readFile } from "node:fs/promises"; import { disk } from "./scenarios.mjs";
const r = process.argv[2]; const { bootMachine, blockDevice } = await import(`${r}/packages/lowland/dist/machine/index.js`); const { guestAgent } = await import(`${r}/packages/lowland/dist/guest/index.js`);
const guest = guestAgent(); const machine = await bootMachine({ cpus: 2, plugins: [guest, disk(blockDevice, new Uint8Array(await readFile(new URL("img-erofs", import.meta.url))))] });
const PY = `
import time,json,re
a=time.perf_counter()
d={str(i):[i]*5 for i in range(60000)}; s=json.dumps(d); assert json.loads(s)==d; re.sub(r"[0-9]+", lambda m: m[0][::-1], s)
b=time.perf_counter()
print("%.0f"%((b-a)*1000))`;
const out = [];
for (let i = 0; i < 10; i++) { const t = performance.now(); const x = await guest.run(["python3", "-c", PY]); out.push([Math.round(performance.now() - t), Number(new TextDecoder().decode(x.stdout))]); }
console.log(r.split("/").at(-1), out.map((x) => x.join("/")).join(" ")); process.exit();
