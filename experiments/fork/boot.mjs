// node boot.mjs CPIO CPUS PASS-REGEX [TIMEOUT_S] : one boot on the perf-stack host (#425)
import { readFileSync } from "node:fs";
const [cpio, cpus, pass, secs = "60"] = process.argv.slice(2);
const { bootMachine, bootConsole, consoleDevice, entropyDevice } = await import(process.env.HOST ?? "/var/tmp/2026-12-22-mmu-spawn/builds/p425/dist/machine/index.js");
let buf = "", m, over = false; const finish = () => { if (!over) { over = true; m?.kill(); } };
const out = () => { const d = new TextDecoder(); return new WritableStream({ write(c) { const s = d.decode(c, { stream: true }); process.stdout.write(s); buf += s; if (/GUEST-EXIT=\d+/.test(buf) || /Kernel panic|vm test (passed|guest failure)/.test(buf)) setTimeout(finish, 100); } }); };
m = await bootMachine({ cpus: Number(cpus), args: ["quiet"], plugins: [bootConsole(out()), consoleDevice(null, out()), entropyDevice(), { configure(s) { s.initramfs.add(readFileSync(cpio)); } }] });
if (over) m.kill();
const t = setTimeout(() => { console.log("\nTIMEOUT"); finish(); }, secs * 1000);
await m.exited.catch(() => {}); clearTimeout(t);
process.exit(new RegExp(pass).test(buf) ? 0 : 1);
