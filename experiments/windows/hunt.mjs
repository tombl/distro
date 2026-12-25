// hunt.mjs PAGE PORT WORKER SECONDS: loads the desktop until time is up; a load that stops is described and kept
import { webkit } from "@playwright/test"; import { readFileSync, readdirSync, appendFileSync } from "node:fs";
const [,, v, port, w, secs] = process.argv, out = `/tmp/nf-up/hunt-${v}-${w}.log`, say = (s) => appendFileSync(out, s + "\n");
const within = (p, ms) => Promise.race([p.catch((e) => "error " + e.message.split("\n")[0]), new Promise((r) => setTimeout(r, ms, "NO ANSWER"))]);
const threads = () => { const all = new Map(), kids = new Set([process.pid]); const st = (f) => { const s = readFileSync(f, "utf8"), r = s.slice(s.lastIndexOf(")") + 2).split(" "); return { name: s.slice(s.indexOf("(") + 1, s.lastIndexOf(")")), state: r[0], parent: +r[1], t: +r[11] + +r[12] }; };
  for (const d of readdirSync("/proc")) if (/^\d+$/.test(d)) try { all.set(+d, st(`/proc/${d}/stat`)); } catch {}
  for (let n = -1; n !== kids.size;) { n = kids.size; for (const [p, x] of all) if (kids.has(x.parent)) kids.add(p); } kids.delete(process.pid);
  const res = new Map(); for (const p of kids) if (/Web|MiniBrowser|pw/i.test(all.get(p)?.name ?? "")) try { for (const t of readdirSync(`/proc/${p}/task`)) { const s = st(`/proc/${p}/task/${t}/stat`); res.set(`${p}/${t}`, { ...s, proc: all.get(p).name }); } } catch {} return res; };
const end = Date.now() + secs * 1000; let browser = await webkit.launch(), ok = 0, bad = 0;
while (Date.now() < end) {
  const page = await (await browser.newContext({ viewport: { width: 1120, height: 680 } })).newPage(); const t0 = Date.now(), errors = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text())); page.on("pageerror", (e) => errors.push(e.message));
  try {
    await page.goto(`http://localhost:${port}/`, { waitUntil: "commit", timeout: 60000 });
    const rows = page.frameLocator('main > lowland-view > iframe[title="Guest session"]').frameLocator('iframe[title="Terminal"]').locator(".xterm-rows");
    await rows.filter({ hasText: "#" }).waitFor({ timeout: 60000 }); ok++; await page.context().close();
  } catch (e) {
    bad++; say(`STOP ${new Date().toLocaleTimeString()} after ${Date.now() - t0} ms, load ${ok + bad}: ${e.message.split("\n")[0]}`);
    const a = threads(); await new Promise((r) => setTimeout(r, 4000)); const b = threads();
    say("page: " + await within(page.evaluate(() => document.querySelector("pre")?.textContent.slice(-900)), 5000)); say("errors: " + errors.join(" | ").slice(0, 600));
    for (const [k, x] of b) { const d = x.t - (a.get(k)?.t ?? 0); if (d > 2) say(`busy ${k} ${x.proc} ${x.name} ${x.state} ${d / 4}%`); }
    say(`threads: ${b.size}`); if (bad <= 1) { say("kept"); browser = await webkit.launch(); } else { await browser.close(); browser = await webkit.launch(); }
  }
}
say(`RESULT ${v} ok ${ok} stopped ${bad}`); if (bad) await new Promise((r) => setTimeout(r, 1500000)); await browser.close(); process.exit(0);
