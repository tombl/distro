// usage: node node.mjs [filter] [repeat]   ROOT=<checkout>
import { readFile } from "node:fs/promises";
const root = process.env.ROOT ?? "/home/user/workspace/repo";
const { bootMachine, blockDevice } = await import(`${root}/packages/lowland/dist/machine/index.js`);
const { guestAgent } = await import(`${root}/packages/lowland/dist/guest/index.js`);
const { run, names } = await import("./scenarios.mjs");
const here = new URL(".", import.meta.url);
const api = { bootMachine, blockDevice, guestAgent,
  erofs: new Uint8Array(await readFile(new URL("img-erofs", here))), ext4: new Uint8Array(await readFile(new URL("img-ext4", here))) };
let failed = 0;
for (const name of names.filter((n) => n.includes(process.argv[2] ?? "")))
  for (let i = 0; i < Number(process.argv[3] ?? 1); i++) {
    const r = await run(api, name);
    if (!r.ok) failed++;
    console.log(`${r.ok ? "ok  " : "FAIL"} ${name.padEnd(32)} ${String(r.took).padStart(6)} ms  close ${r.closed ?? "-"}  ${r.text}`);
  }
process.exit(failed ? 1 : 0);
