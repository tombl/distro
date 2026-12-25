// Firefox on the one-origin demo: is the worker script asked for after the service worker takes the page?
import { createRequire } from "node:module";
const { default: playwright } = await import(createRequire("/home/user/workspace/wt-node/packages/browser-tests/package.json").resolve("@playwright/test"));
const b = await playwright.firefox.launch(); const p = await b.newPage(); const t0 = Date.now(); const at = () => ((Date.now() - t0) / 1000).toFixed(2);
p.on("worker", (w) => { console.log(at(), "worker", w.url().split("/").pop()); w.on("close", () => console.log(at(), "worker closed")); });
p.on("request", (r) => { if (/worker\.js|_sw/.test(r.url())) console.log(at(), "ask", r.url().split("/").pop()); }); p.on("console", (m) => console.log(at(), m.type(), m.text().slice(0, 300)));
await p.addInitScript(() => { const W = Worker; globalThis.Worker = class extends W { constructor(...a) { super(...a); this.addEventListener("error", (e) => console.log("worker error", e.message, e.filename, e.lineno)); } }; navigator.serviceWorker.addEventListener("controllerchange", () => console.log("controllerchange")); });
await p.goto(process.argv[2]); await new Promise((r) => setTimeout(r, 7000)); console.log(at(), "coi", await p.evaluate(() => [crossOriginIsolated, !!navigator.serviceWorker.controller]));
console.log("== reload"); await p.reload(); await new Promise((r) => setTimeout(r, 7000)); console.log((await p.locator("pre").innerText()).split("\n").slice(-4).join("\n")); await b.close();
