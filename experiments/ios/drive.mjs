// node drive.mjs DEVICE MINUTES: serves this directory and runs the page in a simulator's Safari.
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
const [device, minutes] = [process.argv[2], Number(process.argv[3])];
const open = process.env.OPEN_CMD ? (url) => execFileSync(process.env.OPEN_CMD, [url]) : (url) => execFileSync("xcrun", ["simctl", "openurl", device, url]);
const quit = () => { if (!process.env.OPEN_CMD) try { execFileSync("xcrun", ["simctl", "terminate", device, "com.apple.mobilesafari"], { stdio: "ignore" }); } catch {} };
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".wasm": "application/wasm" };
let on_report = () => {};
createServer(async (request, response) => {
  const headers = { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp", "Cache-Control": "no-store" };
  if (request.method === "POST") {
    let body = "";
    for await (const chunk of request) body += chunk;
    on_report(JSON.parse(body));
    return response.writeHead(204, headers).end();
  }
  try {
    let path = normalize(decodeURIComponent(new URL(request.url, "http://localhost").pathname));
    if (path.endsWith("/")) path += "index.html";
    const body = await readFile(join(import.meta.dirname, "public", path));
    // WebKit can load an isolated page for ever if its reply is too fast.
    if (path.endsWith(".html")) await new Promise((resolve) => setTimeout(resolve, 50));
    response.writeHead(200, { ...headers, "Content-Type": types[extname(path)] ?? "application/octet-stream" }).end(body);
  } catch { response.writeHead(404, headers).end(); }
}).listen(5180, "127.0.0.1");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const totals = {};
let agent = "";
async function run(name, lib, mode, of) {
  let id = name;
  let last = "nothing", last_at = Date.now(), started = 0, done = false, crashed = false;
  const results = [];
  on_report = (r) => {
    if (r.id !== id) return;
    last = `${r.kind} ${r.at} ${r.text}`; last_at = Date.now();
    if (r.kind === "start") { agent = r.text; if (r.at <= started) crashed = true; started = r.at; }
    if (r.kind === "result") results.push(r.text);
    if (r.kind === "done") done = true;
  };
  // A simulator can take minutes to open its first page.
  for (let tries = 0; !started && tries < 6; tries++) {
    if (tries) quit(); // a page that opens late must not run beside the next
    id = `${name}-${tries}`;
    try { open(`http://localhost:5180/?id=${id}&lib=${lib}&mode=${mode}&of=${of}`); } catch (error) { console.log(`openurl: ${error.status}`); }
    for (let i = 0; !started && i < 45; i++) await sleep(1000);
  }
  if (!started) return console.log(`IOS ${mode} ${lib}: never opened, not counted`);
  last_at = Date.now();
  while (!done && !crashed && Date.now() - last_at < 90_000) await sleep(250);
  quit();
  const end = done ? "finished" : crashed ? "PAGE CRASHED" : "PAGE FROZE";
  const ok = results.filter((r) => r === "ok").length;
  const key = `${mode} ${lib}`;
  const t = (totals[key] ??= { runs: 0, clean: 0, worked: 0, late: 0, failed: 0, crashed: 0, froze: 0 });
  t.runs++; t.worked += ok; t.late += results.filter((r) => r.startsWith("late")).length; t.failed += results.filter((r) => r.startsWith("FAILED")).length;
  if (done && ok === of) t.clean++; if (end === "PAGE CRASHED") t.crashed++; if (end === "PAGE FROZE") t.froze++;
  console.log(`IOS ${key}: ${ok} of ${of} at once, ${end}${done ? "" : `, last: ${last}`}; ${results.filter((r) => r !== "ok").join("; ")}`);
  await sleep(3000);
}
const until = Date.now() + minutes * 60_000;
const LIBS = ["main", "608"];
for (let round = 0; Date.now() < until; round++)
  for (const mode of ["visit", "reopen"])
    for (const lib of round % 2 ? LIBS.toReversed() : LIBS) await run(`${round}-${mode}-${lib}`, lib, mode, mode === "visit" ? 10 : 5);
console.log(`IOS agent ${agent}`);
for (const [key, t] of Object.entries(totals)) console.log(`IOS TOTAL ${key} ${JSON.stringify(t)}`);
process.exit(0);
