// node boot.mjs <cpio> <out-dir> "<shell commands>" [marker]: boot with GPU and input, run commands, save the last frame as PPM
import { readFileSync, writeFileSync } from "node:fs";
import { bootMachine, consoleDevice, entropyDevice, gpuDevice, inputDevices, bootConsole } from "../../../packages/lowland/dist/machine/index.js";
const [cpio, out, cmd, marker = "ALL DONE"] = process.argv.slice(2);
let frames = 0, last, log = "";
const input = inputDevices();
const enc = new TextEncoder(), dec = new TextDecoder();
let tty; const stdin = new ReadableStream({ start(c) { tty = c; } });
const save = () => { if (!last) return; const { width: w, height: h, data } = last; const rgb = Buffer.alloc(w * h * 3); for (let i = 0; i < w * h; i++) { rgb[i * 3] = data[i * 4]; rgb[i * 3 + 1] = data[i * 4 + 1]; rgb[i * 3 + 2] = data[i * 4 + 2]; } writeFileSync(out, Buffer.concat([Buffer.from(`P6 ${w} ${h} 255\n`), rgb])); };
const done = (code) => { save(); console.log(`\n[host] ${frames} presents`); process.exit(code); };
setTimeout(() => { console.log("[host] timeout"); done(1); }, Number(process.env.TIMEOUT ?? 45) * 1000);
const stdout = new WritableStream({ write(b) { const s = dec.decode(b, { stream: true }); process.stdout.write(s); log += s; if (log.includes("EVTEST READY") && !stdout.sent) { stdout.sent = true; setTimeout(() => {
  input.keyboard.send([[1, 30, 1]]); input.keyboard.send([[1, 30, 0]]); input.pointer.send([[3, 0, 16384], [3, 1, 8192]]); input.pointer.send([[1, 0x110, 1]]); input.pointer.send([[2, 11, -120], [2, 8, -1]]);
  input.touch.send([[3, 0x2f, 0], [3, 0x39, 7], [1, 0x14a, 1], [3, 0x35, 100], [3, 0x36, 200]]); }, 100); }
  if (log.includes("\n" + marker)) setTimeout(() => done(0), 300); } });
const machine = await bootMachine({ cpus: 4, args: (process.env.ARGS ?? "").split(" ").filter(Boolean), initcpio: readFileSync(cpio), plugins: [
  ...(process.env.EARLY ? [bootConsole(new WritableStream({ write(b) { process.stdout.write(b); } }))] : []),
  consoleDevice(stdin, stdout), entropyDevice(), gpuDevice({ width: 1280, height: 720, sink: { present(f) { frames++; last = f; }, cursor() {} } }), input.keyboard, input.pointer, input.touch] });
machine.closed.then(() => done(0), (e) => { console.log("[host] machine failed", e); done(1); });
setTimeout(() => tty.enqueue(enc.encode(cmd + "\n")), Number(process.env.DELAY ?? 1500));
