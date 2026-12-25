// npm.mjs chromium|firefox URL SHOT CMD...: types each command in the workspace's Terminal and waits for it, printing its output, time and the page's network errors
import { createRequire } from "node:module";
const { default: playwright } = await import(createRequire("/home/user/workspace/wt-node/packages/browser-tests/package.json").resolve("@playwright/test"));
const [engine, url, shot, ...commands] = process.argv.slice(2);
const browser = await playwright[engine].launch(engine === "chromium" ? { executablePath: process.env.CHROME, chromiumSandbox: true, args: process.env.NOCORS ? ["--disable-web-security", "--disable-site-isolation-trials"] : [] } : {});
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } }); const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// For measuring only, never in the demo: asks the registry without npm's own headers, so the browser needs no preflight.
if (process.env.NOCORS) await page.addInitScript(() => { const real = globalThis.fetch; globalThis.fetch = (q, o) => { if (!(q instanceof Request) || new URL(q.url).host !== "registry.npmjs.org") return real(q, o); const accept = q.headers.get("accept"); return real(q.url, { method: q.method, headers: accept ? { accept } : {}, credentials: "omit", referrerPolicy: "no-referrer", signal: q.signal }); }; });
let net = []; page.on("request", (r) => { if (/npmjs/.test(r.url())) net.push(["ask", r.method(), r.url().slice(8, 90)]); });
page.on("requestfailed", (r) => { if (/npmjs|https?:/.test(r.url())) net.push(["FAILED", r.method(), r.url().slice(8, 90), r.failure()?.errorText]); });
page.on("console", (m) => { if (/CORS|Cross-Origin|blocked|npmjs/i.test(m.text())) net.push(["console", m.text().slice(0, 420)]); });
const read = async (f) => (await f.locator(".xterm-rows").first().innerText()).replaceAll(" ", " ");
const find = async (sel, test) => { const end = Date.now() + 60000; for (;;) { for (const f of page.frames()) { const t = await f.locator(sel).first().innerText({ timeout: 200 }).catch(() => undefined); if (t !== undefined && test(t.replaceAll(" ", " "))) return f; } if (Date.now() > end) throw new Error("timeout " + sel); await sleep(50); } };
try {
  await page.goto(url); const f = await find(".xterm-rows", (t) => /project #/.test(t)); await f.locator(".xterm-screen").first().click(); await sleep(500);
  let n = 0;
  for (const c of commands) {
    net = []; const mark = `done${++n}`; await page.keyboard.type(`clear; ${c}; echo ${mark.slice(0, 2)}''${mark.slice(2)} $?`); const s = performance.now(); await page.keyboard.press("Enter");
    let text; const end = Date.now() + Number(process.env.LIMIT ?? 180) * 1000;
    do { await sleep(50); text = await read(f); } while (!new RegExp(`${mark} \\d`).test(text) && Date.now() < end);
    console.log(`\n### ${c}\n${text.trim().split("\n").filter((l) => l.trim()).join("\n")}\n--- ${((performance.now() - s) / 1000).toFixed(1)} s; registry requests ${net.filter((x) => x[0] === "ask").length}, failed ${net.filter((x) => x[0] === "FAILED").length}`);
    for (const x of net.filter((x) => x[0] !== "ask").slice(0, 4)) console.log("   ", x.join(" "));
  }
  await page.screenshot({ path: shot });
} finally { await browser.close(); }
