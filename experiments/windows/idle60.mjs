// bench.mjs BROWSER PORT NAME [bench|idle]: hand-over times, or the CPU an idle desktop uses
import { chromium, firefox, webkit } from "@playwright/test"; import { readFileSync, readdirSync } from "node:fs";
const [,, name, port, tag, mode = "bench"] = process.argv; const type = { chromium, firefox, webkit }[name];
const { default: config } = await import("./playwright.config.mjs"); const project = config.projects?.find((p) => p.name === name);
const browser = await type.launch({ ...config.use?.launchOptions, ...project?.use?.launchOptions }); const page = await (await browser.newContext({ ...project?.use, baseURL: undefined })).newPage();
const cpu = () => { // seconds used by every process below this one
  const p = new Map(); for (const d of readdirSync("/proc")) if (/^\d+$/.test(d)) try { const f = readFileSync(`/proc/${d}/stat`, "utf8"); const r = f.slice(f.lastIndexOf(")") + 2).split(" "); p.set(+d, { parent: +r[1], t: (+r[11] + +r[12]) / 100 }); } catch {}
  let sum = 0; for (const [id, x] of p) { let q = id; while (q > 1 && q !== process.pid) q = p.get(q)?.parent ?? 0; if (q === process.pid && id !== process.pid) sum += x.t; } return sum; };
if (mode === "bench") {
  await page.goto(`http://localhost:${port}/bench.html`); await page.waitForFunction(() => S.done, null, { timeout: 170000 });
  const s = await page.evaluate(() => S); if (s.error || !s.log.includes("done")) { console.log(name, tag, "FAILED", s.error, s.reason, s.log.slice(-200)); }
  else for (const k of ["one-cpu", "two-cpus"]) { const v = [...s.log.matchAll(new RegExp(`${k} ([\\d.]+) us`, "g"))].map((m) => +m[1]).slice(2).sort((a, b) => a - b); console.log(name, tag, k, v[v.length >> 1].toFixed(2), "us, fastest", v[0].toFixed(2)); }
} else {
  await page.goto(`http://localhost:${port}/`); await page.waitForTimeout(25000);
  const a = cpu(), t = performance.now(); await page.waitForTimeout(60000); console.log(name, tag, "frames", page.frames().length, "idle desktop", ((cpu() - a) / (performance.now() - t) * 1e5).toFixed(2), "% of one CPU");
}
await browser.close(); process.exit(0);
