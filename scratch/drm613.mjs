// node drm613.mjs <vmlinux> <cpio> <out.ppm> <command> <regex>: like run613.mjs with a 1280x720 GPU; saves the last frame
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
const D = "/home/user/workspace/distro-613/packages/lowland/";
const [vmlinux, cpio, out, cmd, end] = process.argv.slice(2);
copyFileSync(vmlinux, D + "vmlinux.wasm");
const { bootMachine, consoleDevice, entropyDevice, gpuDevice } = await import(D + "dist/machine/index.js");
let tty, log = "", frames = 0, last; const dec = new TextDecoder();
const finish = (c) => { if (last) { const p = Buffer.alloc(last.width * last.height * 3); for (let i = 0; i < last.width * last.height; i++) for (let k = 0; k < 3; k++) p[i * 3 + k] = last.data[i * 4 + k]; writeFileSync(out, Buffer.concat([Buffer.from(`P6 ${last.width} ${last.height} 255\n`), p])); } console.log(`\n[host] ${frames} presents`); process.exit(c); };
const stdin = new ReadableStream({ start(c) { tty = c; } });
const stdout = new WritableStream({ write(b) { const s = dec.decode(b, { stream: true }); process.stdout.write(s); log += s; if (new RegExp(end).test(log)) setTimeout(() => finish(0), 500); } });
setTimeout(() => { console.log("\n[host] TIMEOUT"); finish(2); }, 40000);
const gpu = process.env.NOGPU ? [] : [gpuDevice({ width: 1280, height: 720, sink: { present(f) { frames++; last = f; } } })];
const m = await bootMachine({ cpus: 4, initcpio: readFileSync(cpio), plugins: [consoleDevice(stdin, stdout), entropyDevice(), ...gpu] });
m.closed.catch((e) => { console.log("[host] failed", e); finish(3); });
setTimeout(() => tty.enqueue(new TextEncoder().encode(cmd + "\n")), 1500);
