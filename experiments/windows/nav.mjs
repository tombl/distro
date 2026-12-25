// nav.mjs KIND URL WORKER SECONDS: opens a page in a new context until time is up, and describes any that does not open
import { webkit } from "@playwright/test"; import { mkdtempSync, readFileSync, readdirSync, appendFileSync, copyFileSync, truncateSync, writeFileSync } from "node:fs";
const [,, kind, url, w, secs] = process.argv, id = `${kind}-${w}`, dir = "/tmp/nf-up/nav/out", say = (s) => appendFileSync(`${dir}/${id}.log`, s + "\n"), now = () => (Date.now() / 1000).toFixed(3);
const within = (p, ms) => Promise.race([p.catch((e) => "error " + e.message.split("\n")[0]), new Promise((r) => setTimeout(r, ms, "NO ANSWER"))]), dbg = process.env.DEBUG_FILE;
const st = (f) => { const s = readFileSync(f, "utf8"), r = s.slice(s.lastIndexOf(")") + 2).split(" "); return { name: s.slice(s.indexOf("(") + 1, s.lastIndexOf(")")), state: r[0], parent: +r[1], t: +r[11] + +r[12] }; };
const procs = () => { const all = new Map(), kids = new Set([process.pid]); for (const d of readdirSync("/proc")) if (/^\d+$/.test(d)) try { all.set(+d, st(`/proc/${d}/stat`)); } catch {}
  for (let n = -1; n !== kids.size;) { n = kids.size; for (const [p, x] of all) if (kids.has(x.parent)) kids.add(p); } kids.delete(process.pid);
  return [...kids].map((p) => { const x = all.get(p); let ts = []; try { for (const t of readdirSync(`/proc/${p}/task`)) { const s = st(`/proc/${p}/task/${t}/stat`); let wc = ""; try { wc = readFileSync(`/proc/${p}/task/${t}/wchan`, "utf8"); } catch {} ts.push(`${s.name}:${s.state}:${s.t}:${wc}`); } } catch {} let up = ""; try { up = readFileSync(`/proc/${p}/cmdline`, "utf8").replaceAll("\0", " ").slice(0, 160); } catch {} return `${p} <${x.parent} ${x.name} ${x.state} cpu ${x.t} | ${up} | ${ts.join(" ")}`; }); };
const end = Date.now() + secs * 1000, full = kind.startsWith("full"); let browser = null, kept = null; const own = /^(swo|real)/.test(kind); if (!own) browser = await webkit.launch(); let ok = 0, bad = 0, times = [], setups = 0;
process.on("exit", () => { times.sort((a, b) => a - b); say(`RESULT ${kind} opened ${ok} stopped ${bad} setup failed ${setups} open ms median ${times[times.length >> 1]} max ${times.at(-1)}`); });
while (Date.now() < end) {
  try { truncateSync(dbg); } catch {} const n = ok + bad + 1, target = `${url}${url.includes("?") ? "&" : "?"}l=${id}.${n}`, t0 = Date.now(), ev = [];
  if (own && !kept) { const c = await webkit.launchPersistentContext(mkdtempSync("/tmp/nf-up/nav/prof-"), { viewport: { width: 1120, height: 680 } }), p = c.pages()[0] ?? await c.newPage(); p.on("console", (m) => say("page says " + m.text())); p.on("pageerror", (e) => say("page error " + e.message)); await p.goto(url + "?setup", { timeout: 30000 }); await p.waitForFunction(() => document.title === "ready", null, { timeout: 30000 }); kept = c; }
  const context = own ? kept : await browser.newContext({ viewport: { width: 1120, height: 680 } }); let page = await context.newPage(); if (kind === "sw") { try { await page.goto(url + "?setup", { timeout: 30000 }); await page.waitForFunction(() => document.title === "ready", null, { timeout: 20000 }); const p2 = await context.newPage(); await page.close(); page = p2; } catch (e) { say(now() + " SETUP " + n + " " + e.message.split("\n")[0]); setups++; await context.close().catch(() => {}); if (setups % 5 === 0) { await browser.close(); browser = await webkit.launch(); } continue; } }
  const made = Date.now() - t0;
  for (const e of ["request", "response", "requestfailed", "requestfinished"]) page.on(e, (r) => r.url().includes("l=" + id) && ev.push(`${now()} ${e}`)); page.on("framenavigated", (f) => ev.push(`${now()} navigated ${f.url()}`)); page.on("crash", () => ev.push("crash"));
  const t1 = Date.now();
  if (kind.startsWith("frz")) { const pid = procs().find((l) => /MiniBrowser --/.test(l))?.split(" ")[0]; if (!pid) say("no browser process"); const wait = Math.random() * +(process.env.SWEEP ?? 20); setTimeout(() => { try { process.kill(+pid, "SIGSTOP"); } catch {} }, wait); setTimeout(() => { try { process.kill(+pid, "SIGCONT"); } catch {} }, wait + 200); }
  try { await page.goto(target, { waitUntil: "commit", timeout: kind.startsWith("frz") ? 8000 : 30000 }); times.push(Date.now() - t1); ok++;
    if (full) { const rows = page.frameLocator('main > lowland-view > iframe[title="Guest session"]').frameLocator('iframe[title="Terminal"]').locator(".xterm-rows"); await within(rows.filter({ hasText: "#" }).waitFor({ timeout: 60000 }), 61000).then((x) => typeof x === "string" && say(`${now()} GUEST ${n} ${x}`)); }
    await within((own ? page : context).close(), 30000).then((x) => typeof x === "string" && say(`${now()} CLOSE ${n} ${x}`));
  } catch (e) { bad++; say(`${now()} STOP ${target} began ${t1 / 1000} page made in ${made} ms: ${e.message.split("\n")[0]}`); say("events: " + ev.join(", "));
    try { copyFileSync(dbg, `${dir}/${id}.${n}.proto`); } catch {} writeFileSync(`${dir}/${id}.${n}.procs`, procs().join("\n"));
    if (own) { await within(kept.close(), 10000); kept = null; continue; }
    say("old page answers: " + await within(page.evaluate(() => location.href), 5000)); const c2 = await within(browser.newContext(), 10000), p2 = typeof c2 === "string" ? c2 : await within(c2.newPage(), 10000);
    say("another page in this browser: " + (typeof p2 === "string" ? p2 : (typeof await within(p2.goto(target + "-again", { waitUntil: "commit" }), 15000)))); say("same page again: " + (typeof await within(page.goto(target + "-retry", { waitUntil: "commit", timeout: 15000 }).then((r) => r.status()), 16000)));
    try { copyFileSync(dbg, `${dir}/${id}.${n}.proto2`); } catch {} await within(browser.close(), 10000); browser = await webkit.launch(); }
}
await (kept ?? browser)?.close(); process.exit(0);
