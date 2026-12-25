// what `lowland run` does with SIGTERM: child.kill() on a program that computes
import { readFile } from "node:fs/promises"; import { disk } from "./scenarios.mjs";
const r = process.env.ROOT; const { bootMachine, blockDevice } = await import(`${r}/packages/lowland/dist/machine/index.js`); const { guestAgent } = await import(`${r}/packages/lowland/dist/guest/index.js`);
const guest = guestAgent(); await bootMachine({ cpus: 2, plugins: [guest, disk(blockDevice, new Uint8Array(await readFile(new URL("img-erofs", import.meta.url))))] });
const child = await guest.exec(["busy"]); await new Promise((f) => setTimeout(f, 500)); const t = performance.now(); void child.kill("SIGTERM");
console.log(r.split("/").at(-1), JSON.stringify(await Promise.race([child.status, new Promise((f) => setTimeout(f, 10000, "STILL RUNNING after 10 s"))])), Math.round(performance.now() - t), "ms"); process.exit();
