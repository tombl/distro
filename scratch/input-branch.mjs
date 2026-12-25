// node input613.mjs <vmlinux> <cpio>: boots with keyboard, pointer and touchscreen, runs evtest and sends one of each
import { copyFileSync, readFileSync } from "node:fs";
const D = "/home/user/workspace/distro-input/packages/lowland/";
const [vmlinux, cpio] = process.argv.slice(2);
copyFileSync(vmlinux, D + "vmlinux.wasm");
const { bootMachine, consoleDevice, entropyDevice, inputDevices } = await import(D + "dist/machine/index.js");
let tty, log = "", sent = false; const dec = new TextDecoder();
const i = inputDevices();
const stdin = new ReadableStream({ start(c) { tty = c; } });
const stdout = new WritableStream({ write(b) { const s = dec.decode(b, { stream: true }); process.stdout.write(s); log += s;
  if (!sent && /EVTEST READY/.test(log)) { sent = true;
    i.keyboard.send([[1, 30, 1]]); i.keyboard.send([[1, 30, 0]]);                      // A down, up
    i.pointer.send([[3, 0, 1234], [3, 1, 5678]]); i.pointer.send([[1, 0x110, 1]]); i.pointer.send([[1, 0x110, 0]]); i.pointer.send([[2, 8, -1]]); // move, click, wheel
    i.touch.send([[3, 47, 0], [3, 57, 7], [3, 53, 111], [3, 54, 222], [1, 330, 1]]);   // finger down
    setTimeout(() => { console.log("\n[host] end"); process.exit(0); }, 1500); } } });
setTimeout(() => { console.log("\n[host] TIMEOUT"); process.exit(2); }, 30000);
const m = await bootMachine({ cpus: 4, initcpio: readFileSync(cpio), plugins: [consoleDevice(stdin, stdout), entropyDevice(), i.keyboard, i.pointer, i.touch] });
m.closed.catch((e) => { console.log("[host] failed", e); process.exit(3); });
setTimeout(() => tty.enqueue(new TextEncoder().encode("evtest\n")), 1500);
