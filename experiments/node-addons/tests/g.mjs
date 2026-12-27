// g.mjs [--cpus N] [--share DIR=GUESTPATH]... [--image F] [--cwd D] [--timeout S] -- command...: one guest with a network, one command.
import { openSync, readSync, statSync } from "node:fs";
import { parseArgs } from "node:util"; import { createConnection } from "node:net"; import { resolve4 } from "node:dns/promises"; import { once } from "node:events"; import { Duplex } from "node:stream";
const L = "/work/roots/lowland/dist";
const [{ blockDevice, bootMachine, bootConsole, entropyDevice, fileSystemDevice }, { guestAgent }, { NodeFS }, { createNetwork }] = await Promise.all(["machine/index.js", "guest/index.js", "node/fs.js", "network/index.js"].map((f) => import(`${L}/${f}`)));
const { values: v, positionals: argv } = parseArgs({ allowPositionals: true, options: { cpus: { type: "string", default: "4" }, share: { type: "string", multiple: true, default: [] }, env: { type: "string", multiple: true, default: [] }, image: { type: "string", default: "/work/guest/base.erofs" }, cwd: { type: "string", default: "/root" }, timeout: { type: "string", default: "100" }, offline: { type: "boolean", default: false } } });
let log = ""; const d = new TextDecoder();
const fd = openSync(v.image), agent = guestAgent();
const net = createNetwork({ resolveDns: async (h) => { if (v.offline) throw new Error("offline"); return resolve4(h); }, async connectTcp(s) { if (v.offline) throw new Error("offline"); const c = createConnection({ host: s.target.hostname, port: s.target.port, signal: s.signal, allowHalfOpen: true }); await once(c, "connect"); const w = Duplex.toWeb(c); await Promise.all([s.readable.pipeTo(w.writable), w.readable.pipeTo(s.writable)]); } });
process.on("uncaughtException", (e) => { console.error(String(e), log.slice(-1800)); process.exit(1); });
const machine = await bootMachine({ cpus: +v.cpus, plugins: [blockDevice({ capacity: statSync(v.image).size, read: (o, t) => readSync(fd, t, 0, t.byteLength, o) }), agent, net.attach(agent), entropyDevice(), bootConsole(new WritableStream({ write(c) { log += typeof c === "string" ? c : d.decode(c); } })), ...v.share.map((s, i) => fileSystemDevice(new NodeFS(s.split("=")[0]), { tag: `share${i}`, cache: false }))] });
let code = 1;
try {
  for (const [i, s] of v.share.entries()) { const p = s.split("=")[1]; await agent.fs.mkdir(p, { recursive: true }); await agent.mount(`share${i}`, p, { type: "virtiofs" }); }
  await agent.run(["ifconfig", "lo", "up"]); await agent.fs.writeTextFile("/etc/resolv.conf", `nameserver ${net.gateway}\n`); await agent.fs.writeTextFile("/etc/hosts", "127.0.0.1 localhost\n");
  const child = await agent.exec(argv, { cwd: v.cwd, env: { PATH: "/usr/bin:/bin", HOME: "/root", ...Object.fromEntries(v.env.map((e) => e.split(/=(.*)/s).slice(0, 2))) } });
  const timer = setTimeout(() => { console.error("TIMEOUT"); child.kill("SIGKILL").catch(() => {}); setTimeout(() => process.exit(124), 3000); }, v.timeout * 1000);
  await child.stdin.close().catch(() => {});
  const pipe = async (s, to) => { for await (const c of s) to.write(c); };
  await Promise.all([pipe(child.stdout, process.stdout), pipe(child.stderr, process.stderr)]);
  const st = await child.status; clearTimeout(timer); code = st.success ? 0 : st.code || 1; if (st.signal != null) console.error("signal", st, log.slice(-1500));
} catch (e) { console.error(e, log.slice(-3000)); }
process.exit(code);
