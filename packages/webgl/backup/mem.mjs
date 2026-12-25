// node mem.mjs chromium|firefox|webkit PORT KB COUNT... : memory of N GL contexts
import { createRequire } from "node:module";
import { readFileSync, readdirSync } from "node:fs";
const require = createRequire("/home/user/workspace/repo/packages/browser-tests/package.json");
const pw = createRequire(require.resolve("@playwright/test"))("playwright");
const [name, port, kb, ...counts] = process.argv.slice(2);
const options = name === "firefox" ? { headless: !process.env.DISPLAY, firefoxUserPrefs: { "webgl.force-enabled": true, "webgl.disabled": false, "webgl.forbid-software": false, "gfx.webrender.software": true } }
  : name === "chromium" ? { executablePath: "/home/user/.agent-browser/browsers/chrome-159.0.8154.112/chrome", args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--ignore-gpu-blocklist", "--no-sandbox"] } : {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function pss(root) {
  const parents = new Map();
  for (const pid of readdirSync("/proc").filter((p) => /^\d+$/.test(p))) try {
    parents.set(+pid, +readFileSync(`/proc/${pid}/stat`, "utf8").replace(/^.*\) /, "").split(" ")[1]); } catch {}
  const mine = (p) => { for (; p > 1; p = parents.get(p)) if (p === root) return true; return false; };
  let total = 0;
  for (const pid of parents.keys()) if (mine(pid)) try { total += +/^Pss:\s+(\d+)/m.exec(readFileSync(`/proc/${pid}/smaps_rollup`, "utf8"))[1]; } catch {}
  return total / 1024;
}
for (const count of counts) {
  const server = await pw[name].launchServer(options);
  const browser = await pw[name].connect(server.wsEndpoint());
  const page = await browser.newPage();
  page.on("pageerror", (e) => console.log("pageerror", e.message));
  await page.goto(`http://localhost:${port}/?bare&vsync=0`);
  await page.waitForFunction(() => globalThis.ready === true, null, { timeout: 60000 });
  await page.evaluate(() => { globalThis.heaps = []; const make = lg.create; lg.create = (...a) => { const c = make.apply(lg, a); if (c.heap && !a.length) heaps.push(new WeakRef(c.heap.buffer ?? c.heap)); return c; }; });
  const alive = () => page.evaluate(() => heaps.filter((h) => h.deref()).length);
  const settle = async () => { for (let i = 0; i < 3; i++) { await page.requestGC(); await sleep(700); } const v = []; for (let i = 0; i < 5; i++) { v.push(pss(server.process().pid)); await sleep(200); } return v.sort((a, b) => a - b)[2]; };
  await page.evaluate(() => run("contexts", "", ["1", "0"])); // loads what every context shares
  const before = await settle();
  const log = () => page.evaluate(() => document.querySelector("#log").textContent);
  for (const end of ["exits", "is killed"]) {
    const seen = (await log()).length;
    await page.evaluate(([n, kb]) => { globalThis.done = run("contexts", "", [n, kb, "600"]); }, [count, kb]);
    for (let i = 0; i < 120 && !/draws right/.test((await log()).slice(seen)); i++) await sleep(500);
    const made = await page.evaluate(() => sh("pidof contexts"));
    const during = await settle(), live = await alive();
    // SIGTERM on sleep ends the program like an exit would not; so let "exits" run to its own end below.
    if (end === "exits") await page.evaluate(() => sh("killall -TERM contexts")); else await page.evaluate(() => sh("killall -9 contexts"));
    await page.evaluate(() => done);
    const soon = await alive(), after = await settle(), left = await alive();
    console.log(`${name}:${port === '8095' ? 'shared' : 'own'} ${count}x${kb}KB ${end === "exits" ? "TERM" : "KILL"} | before ${before.toFixed(0)} during ${during.toFixed(0)} (+${(during - before).toFixed(0)}, ${((during - before) / count).toFixed(2)}/ctx) after ${after.toFixed(0)} MB | heaps live ${live}, after end ${soon}, after GC ${left} | ${(await log()).slice(seen).trim().split("\n").filter((l) => /draws|failed/.test(l)).join("; ")}`);
  }
  await browser.close(); await server.close();
}
