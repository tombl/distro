// node cost.mjs ENGINE MINUTES: times main and the change in turn, each in a fresh browser or process.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
const [engine, minutes] = [process.argv[2], Number(process.argv[3])];
// main; main with linux#163's kernel; #608 with its own file; #608 now
const LIBS = ["main", "k163", "file", "608"];
const root = join(import.meta.dirname, "public");
if (engine === "one") {
  const { bench } = await import("./public/core.js");
  console.log(JSON.stringify(await bench(join(root, process.argv[3]), new Uint8Array(await readFile(join(root, "rootfs.erofs"))))));
  process.exit(0);
}
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".wasm": "application/wasm" };
createServer(async (request, response) => {
  const headers = { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" };
  const path = normalize(decodeURIComponent(new URL(request.url, "http://localhost").pathname));
  try {
    const body = path === "/empty.html" ? "<!doctype html>" : await readFile(join(root, path));
    if (path.endsWith(".html")) await new Promise((resolve) => setTimeout(resolve, 50));
    response.writeHead(200, { ...headers, "Content-Type": types[extname(path)] ?? "application/octet-stream" }).end(body);
  } catch { response.writeHead(404, headers).end(); }
}).listen(5181, "127.0.0.1");
const after = (ms) => new Promise((_, reject) => setTimeout(() => reject(new Error("no answer")), ms).unref());
const playwright = engine === "node" ? null : await import("playwright");
async function once(lib) {
  if (!playwright) {
    const child = spawn(process.execPath, [import.meta.filename, "one", lib], { stdio: ["ignore", "pipe", "inherit"] });
    let text = "";
    child.stdout.on("data", (d) => (text += d));
    try { await Promise.race([new Promise((r) => child.on("close", r)), after(150_000)]); } finally { child.kill("SIGKILL"); }
    return JSON.parse(text);
  }
  const browser = await playwright[engine].launch();
  try {
    const page = await browser.newPage();
    await page.goto("http://127.0.0.1:5181/empty.html");
    return await Promise.race([after(150_000), page.evaluate(async (lib) => {
      const { bench } = await import("/core.js");
      return bench(`/${lib}`, new Uint8Array(await (await fetch("/rootfs.erofs")).arrayBuffer()));
    }, lib)]);
  } finally { await browser.close(); }
}
const until = Date.now() + minutes * 60_000;
for (let k = 0; Date.now() < until; k++) for (let j = 0; j < 4; j++) {
  const lib = LIBS[(k + j) % 4];
  let r;
  try { r = await once(lib); } catch (error) { r = { failed: String(error).slice(0, 200) }; }
  console.log(`COST ${JSON.stringify({ engine, k, lib, ...r })}`);
}
process.exit(0);
