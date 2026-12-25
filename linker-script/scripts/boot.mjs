// node boot.mjs <initcpio>: boots packages/lowland with a console and prints it.
import { readFileSync } from "node:fs";
import { bootMachine, bootConsole, entropyDevice } from "/home/user/workspace/repo/packages/lowland/src/machine/index.ts";
const t0 = performance.now();
const out = new WritableStream({ write(b) { process.stdout.write(b); } });
const m = await bootMachine({ cpus: Number(process.env.CPUS ?? 2), args: (process.env.ARGS ?? "loglevel=8").split(" "), plugins: [bootConsole(out), entropyDevice()], initcpio: process.argv[2] ? readFileSync(process.argv[2]) : undefined });
console.log("\nhost: boot() returned after", (performance.now() - t0).toFixed(0), "ms");
setTimeout(() => { m.close(); process.exit(0); }, Number(process.env.MS ?? 4000));
m.closed.then(() => { console.log("host: closed"); process.exit(0); }, (e) => { console.log("host: failed", e.message); process.exit(1); });
