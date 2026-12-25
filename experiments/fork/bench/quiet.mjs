// node quiet.mjs OUT ROUNDS CPUSET PLAN... : wall times, one boot at a time, only while the CPUs in CPUSET are idle; order alternates each round.
// PLAN = engine:kind:workload:iters   (engine node|chromium|firefox|webkit). A boot is kept only if other processes used <5% of CPUSET meanwhile.
import fs from "node:fs"; import { spawnSync, spawn } from "node:child_process";
const [out, rounds, set, ...plan] = process.argv.slice(2), ARMS = (process.env.ARMS ?? "base,new").split(","), cpus = process.env.CPUS ?? "2", MAXH = +(process.env.HOURS ?? 1.5);
const list = set.split(",").flatMap((r) => { const [a, b = a] = r.split("-").map(Number); return Array.from({ length: b - a + 1 }, (_, i) => a + i); });
const cg = fs.readFileSync("/proc/self/cgroup", "utf8").trim().split("::")[1], mine = () => +/usage_usec (\d+)/.exec(fs.readFileSync(`/sys/fs/cgroup${cg}/cpu.stat`, "utf8"))[1] / 1e6;
const busy = () => { let s = 0; for (const l of fs.readFileSync("/proc/stat", "utf8").split("\n")) { const f = l.split(/\s+/); if (/^cpu\d/.test(f[0]) && list.includes(+f[0].slice(3))) s += (+f[1] + +f[2] + +f[3] + +f[6] + +f[7]) / 100; } return s; };
const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000)), T0 = Date.now(), late = () => Date.now() - T0 > MAXH * 3.6e6;
async function idle() { for (;;) { const b = busy(); await sleep(1); if ((busy() - b) / list.length < 0.05) return true; if (late()) return false; await sleep(4); } }
const run = (a) => new Promise((r) => { const c = spawn("taskset", ["-c", set, "node", ...a], { env: { ...process.env, CPUS: cpus }, stdio: ["ignore", "pipe", "ignore"] }); let o = ""; c.stdout.on("data", (d) => o += d); c.on("exit", () => r(o.trim().split("\n").pop())); });
let kept = 0, tossed = 0;
for (let r = 0; r < rounds; r++) for (const p of plan) { const [e, k, w, it] = p.split(":"); for (const a of r % 2 ? [...ARMS].reverse() : ARMS) for (let t = 0; t < 4; t++) {
  if (!(await idle())) { fs.appendFileSync(out, JSON.stringify({ stopped: "machine never went idle", kept, tossed }) + "\n"); process.exit(1); }
  const b0 = busy(), m0 = mine(), t0 = Date.now(); const l = await run(e === "node" ? ["run.mjs", `cpio/${k}.${a}.cpio`, w, it] : ["browser.mjs", e, w, it, cpus, `${k}.${a}.cpio`]); await sleep(0.2);
  const s = (Date.now() - t0) / 1000, other = Math.max(0, busy() - b0 - (mine() - m0)) / (s * list.length); let j; try { j = JSON.parse(l); } catch { j = { ok: false, log: l }; }
  const keep = other < 0.05; fs.appendFileSync(out, JSON.stringify({ engine: e, kind: k, arm: a, w, round: r, other: +other.toFixed(3), keep, ...j }) + "\n"); keep ? kept++ : tossed++; if (keep) break; } }
fs.appendFileSync(out, JSON.stringify({ done: true, kept, tossed }) + "\n");
