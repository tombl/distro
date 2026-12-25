// node run613.mjs <vmlinux> <cpio> <command> <regex that ends it>: boots a kernel on distro-613's host code, console only
import { copyFileSync, readFileSync } from "node:fs";
const D = "/home/user/workspace/distro-613/packages/lowland/";
const [vmlinux, cpio, cmd, end] = process.argv.slice(2);
copyFileSync(vmlinux, D + "vmlinux.wasm");
const { bootMachine, consoleDevice, entropyDevice } = await import(D + "dist/machine/index.js");
let tty, log = ""; const dec = new TextDecoder();
const stdin = new ReadableStream({ start(c) { tty = c; } });
const stdout = new WritableStream({ write(b) { const s = dec.decode(b, { stream: true }); process.stdout.write(s); log += s; if (new RegExp(end).test(log)) setTimeout(() => process.exit(0), 200); } });
setTimeout(() => { console.log("\n[host] TIMEOUT"); process.exit(2); }, 40000);
const m = await bootMachine({ cpus: 4, initcpio: readFileSync(cpio), plugins: [consoleDevice(stdin, stdout), entropyDevice()] });
m.closed.catch((e) => { console.log("[host] failed", e); process.exit(3); });
setTimeout(() => tty.enqueue(new TextEncoder().encode(cmd + "\n")), 1500);
