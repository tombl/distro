// sw.mjs: when does Firefox give a service worker the requests of an iframe that was written with document.write()?
import { createServer } from "node:http"; import { createRequire } from "node:module";
const pw = createRequire("/home/tom/.t3/worktrees/distro/vscode/experiments/code/measure/x.js")("playwright");
const outer = (port, q) => `<!doctype html><iframe allow="cross-origin-isolated" src="http://localhost:${port}/pre/index.html${q}" width=600 height=300></iframe>`;
const inner = `<!doctype html><script type=module>
const params = new URLSearchParams(location.search), mode = params.get("mode"), target = params.get("target");
await navigator.serviceWorker.register("service-worker.js"); await navigator.serviceWorker.ready;
if (!navigator.serviceWorker.controller) await new Promise((r) => navigator.serviceWorker.addEventListener("controllerchange", r, { once: true }));
const f = document.createElement("iframe"); f.allow = "cross-origin-isolated"; f.sandbox = "allow-same-origin allow-scripts"; f.src = "fake.html"; document.body.append(f);
await new Promise((r) => f.contentWindow.addEventListener("DOMContentLoaded", r) || (f.onload = r));
await new Promise((r) => setTimeout(r, 50));
const html = '<!doctype html><body><p id=out>none</p><script type=module src="' + target + '"><\\/script>';
if (mode === "write") { f.contentDocument.open(); f.contentDocument.write(html); f.contentDocument.close(); }
else { const s = f.contentDocument.createElement("script"); s.type = "module"; s.src = target; const p = f.contentDocument.createElement("p"); p.id = "out"; p.textContent = "none"; f.contentDocument.body.append(p, s); }
await new Promise((r) => setTimeout(r, 2500));
window.result = {  isolated: crossOriginIsolated, controlled: !!f.contentWindow.navigator.serviceWorker?.controller, loaded: f.contentDocument.getElementById("out")?.textContent };
fetch("/report?" + encodeURIComponent(location.search + " " + JSON.stringify(window.result)));
</script><body>`;
const worker = `self.addEventListener("install",()=>skipWaiting());self.addEventListener("activate",(e)=>e.waitUntil(clients.claim()));
self.addEventListener("fetch",(e)=>{ if(new URL(e.request.url).pathname==="/x.js") e.respondWith(new Response("document.getElementById('out').textContent='from worker'",{headers:{"Content-Type":"text/javascript","Access-Control-Allow-Origin":"*","Cross-Origin-Resource-Policy":"cross-origin"}})); });`;
const bridge = `self.addEventListener("install",()=>skipWaiting());self.addEventListener("activate",(e)=>e.waitUntil(clients.claim()));self.addEventListener("fetch",(e)=>{e.respondWith(fetch(e.request))});`;
let coep = true;
const serve = (port) => new Promise((ok) => createServer((q, r) => {
  const path = q.url.split("?")[0];
  if (path === '/report') console.log('  report', decodeURIComponent(q.url.split('?')[1]));
  const h = { "Cache-Control": "no-store", ...(coep ? { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp", "Cross-Origin-Resource-Policy": "cross-origin" } : {}) };
  const js = path.endsWith(".js");
  r.writeHead(200, { ...h, "Content-Type": js ? "text/javascript" : "text/html" });
  r.end(path === "/" ? outer(7601, new URL(q.url, "http://x").search) : path === "/pre/index.html" ? inner : path === "/pre/service-worker.js" ? worker : path === "/bridge.js" ? bridge : "<!doctype html><title>Fake</title><body></body>");
}).listen(port, "localhost", ok));
await serve(7600); await serve(7601);
const targets = ["https://res.example.invalid/x.js", "https://a+b.example.com/x.js", "https://a.example.com/x.js", "http://localhost:7601/x.js", "http://127.0.0.1:7601/x.js"];
const url = (mode, target) => `http://localhost:7601/pre/index.html?mode=${mode}&target=${encodeURIComponent(target)}`;
const which = process.argv[2];
coep = true;
if (which.startsWith("/")) {
  const { spawn } = await import("node:child_process"); const { mkdtempSync } = await import("node:fs");
  const p = spawn(which, ["--headless", "--no-remote", "--profile", mkdtempSync("/tmp/ffsw-"), ...targets.map((t) => url("write", t))], { stdio: "ignore" });
  await new Promise((r) => setTimeout(r, 25000)); p.kill(); process.exit();
}
const browser = await pw[which].launch(which === "chromium" ? { executablePath: process.env.CHROME } : {});
await Promise.all(["write", "append"].flatMap((mode) => targets.map(async (t) => {
  const page = await (await browser.newContext()).newPage(); await page.goto(url(mode, t));
  await page.waitForFunction("window.result", undefined, { timeout: 20000 }).catch((e) => console.log("failed", mode, t, e.message.split("\n")[0]));
})));
await browser.close(); process.exit();
