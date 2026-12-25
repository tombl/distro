// usage: irq.mjs <runs>, from a checkout; boots its own packages/lowland in Node.
import { readFileSync } from "node:fs"; import { execFileSync } from "node:child_process";
const root = process.cwd() + "/packages/lowland/dist/";
const lib = { ...await import(root + "machine/index.js"), ...await import(root + "guest/index.js") };
const assets = process.env.LOWLAND_TEST_ASSETS ?? execFileSync("nix", ["build", ".#test-assets", "--no-link", "--print-out-paths"], { encoding: "utf8" }).trim();
const bytes = new Uint8Array(readFileSync(assets + "/rootfs.erofs"));
const idle_cpu = new Function(readFileSync(new URL("guest.js", import.meta.url), "utf8") + "; return idle_cpu;")();
for (let i = 0; i < Number(process.argv[2]); i++) console.log(await idle_cpu(lib, bytes));
process.exit(0);
