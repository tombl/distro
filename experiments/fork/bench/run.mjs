// node run.mjs CPIO WORKLOAD ITERS [CTLDIR] -> JSON {ms:[..], ok}; counters cover the second half of the iterations
import fs from "node:fs";
const [cpio, W, iters, ctl] = process.argv.slice(2), cpus = +(process.env.CPUS ?? 4);
const { bootMachine, bootConsole, consoleDevice, entropyDevice } = await import(process.env.HOST ?? "/var/tmp/2026-12-22-mmu-spawn/builds/p425/dist/machine/index.js");
const c = ctl && fs.openSync(ctl + "/ctl", "w"), a = ctl && fs.openSync(ctl + "/ack", "r"), perf = (s) => { if (ctl) { fs.writeSync(c, s + "\n"); fs.readSync(a, Buffer.alloc(16)); } };
const ms = []; let bad = 0, buf = "", t0, m, over = false, log = ""; const end = () => { over = true; m?.kill(); };
const out = () => { const d = new TextDecoder(); return new WritableStream({ write(x) { const now = performance.now(); buf += d.decode(x, { stream: true }); const l = buf.split(/\r?\n/); buf = l.pop();
  for (const s of l) { const [k, n, r] = s.split(" "); if (k === "@B") { if (n > iters / 2) perf("enable"); t0 = performance.now(); } else if (k === "@E") { ms.push(+(now - t0).toFixed(1)); if (n > iters / 2) perf("disable"); if (r !== "0") bad++; } else if (k === "@DONE") end(); else { log += s + "\n"; if (/Kernel panic/.test(s)) end(); } } } }); };
m = await bootMachine({ cpus, args: ["quiet", `W=${W}`, `ITERS=${iters}`], plugins: [bootConsole(out()), consoleDevice(null, out()), entropyDevice(), { configure(s) { s.initramfs.add(fs.readFileSync(cpio)); } }] });
if (over) m.kill(); const t = setTimeout(() => { log += "TIMEOUT"; end(); }, 100000); await m.exited.catch((e) => { log += e; }); clearTimeout(t);
console.log(JSON.stringify({ w: W, cpio: cpio.split("/").pop(), ok: ms.length === +iters && !bad, ms, log: ms.length === +iters && !bad ? undefined : log.slice(-600) })); process.exit(0);
