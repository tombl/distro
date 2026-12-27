// ff.mjs LOWLAND IMAGE PLAYWRIGHT: `vite build` in a guest in Firefox (FF is its executable), with and without the hook
import http from "node:http"; import { createReadStream, statSync } from "node:fs"; import { extname, join, normalize } from "node:path"; import { pathToFileURL } from "node:url";
const [lowland, image, playwright] = process.argv.slice(2); const { firefox } = await import(pathToFileURL(playwright)); const type = { ".html": "text/html", ".js": "text/javascript", ".wasm": "application/wasm" };
const server = http.createServer((q, r) => { const p = normalize(new URL(q.url, "http://x").pathname), f = p === "/image" ? image : p === "/" ? join(import.meta.dirname, "web/index.html") : p.startsWith("/lowland/") ? join(lowland, p.slice(8)) : ""; let s; try { s = statSync(f); } catch {} if (!s?.isFile()) return void r.writeHead(404).end(); r.writeHead(200, { "content-type": type[extname(f)] ?? "application/octet-stream", "content-length": s.size, "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp" }); createReadStream(f).pipe(r); });
await new Promise((r) => server.listen(0, "127.0.0.1", r)); const timer = setTimeout(() => { console.log("TIMEOUT"); process.exit(124); }, 90e3);
const browser = await firefox.launch({ executablePath: process.env.FF }); console.log("Firefox", browser.version()); const page = await browser.newPage(); page.on("pageerror", (e) => console.log("page error", String(e))); page.on("console", (m) => /deprecated/.test(m.text()) || console.log("console", m.text().slice(0, 300)));
await page.goto(`http://127.0.0.1:${server.address().port}/`); await page.waitForFunction(() => globalThis.ready); await page.evaluate(() => boot(4));
const run = async (what, argv, env) => { const r = await page.evaluate(([a, e]) => run(a, e), [argv, env]); console.log(`@@ ${what}: ${JSON.stringify(r.status)} ${r.ms} ms\n${(r.out + r.err).slice(0, 1500)}`); }; const H = { NODE_OPTIONS: "--require=/hook/ports.cjs" };
try { await run("copy", ["cp", "-r", "/project", "/root/app"]);
  await run("lightningcss by hand", ["sh", "-c", "cd app && node -e 'const { transform } = require(\"lightningcss\"); console.log(String(transform({ filename: \"a.css\", code: Buffer.from(\".a { color: rgb(255, 0, 0) }\"), minify: true }).code))'"], H);
  await run("vite build", ["sh", "-c", "cd app && node_modules/.bin/vite build"], H); await run("vite build again", ["sh", "-c", "cd app && node_modules/.bin/vite build"], H);
  await run("without the hook", ["sh", "-c", "cd app && node_modules/.bin/vite build 2>&1 | grep -m2 -i error"]);
} catch (e) { console.log(String(e), await page.evaluate(() => log.slice(-1500))); }
clearTimeout(timer); await browser.close(); process.exit(0);
