// usage: node browser.mjs <chromium|firefox|webkit> [filter]; ROOT=<checkout>. Run inside the browser check's nix develop.
import { createServer } from "node:http"; import { readFile } from "node:fs/promises"; import { createRequire } from "node:module";
const root = process.env.ROOT ?? "/home/user/workspace/repo";
const pw = createRequire("/home/user/workspace/repo/packages/browser-tests/package.json")("@playwright/test");
const here = new URL(".", import.meta.url).pathname;
const type = (p) => p.endsWith(".js") || p.endsWith(".mjs") ? "text/javascript" : p.endsWith(".wasm") ? "application/wasm" : p === "/" ? "text/html" : "application/octet-stream";
const page_html = `<!doctype html><script type="module">
import { bootMachine, blockDevice } from "/lowland/dist/machine/index.js";
import { guestAgent } from "/lowland/dist/guest/index.js";
import { run, names } from "/x/scenarios.mjs";
const get = async (p) => new Uint8Array(await (await fetch(p)).arrayBuffer());
const [erofs, ext4] = await Promise.all([get("/x/img-erofs"), get("/x/img-ext4")]);
globalThis.lib = { bootMachine, blockDevice, guestAgent, erofs, ext4 };
globalThis.names = names; globalThis.runCase = (name) => run(lib, name);
</script>`;
const server = createServer(async (q, r) => {
  const p = decodeURIComponent(new URL(q.url, "http://x").pathname);
  const file = p.startsWith("/lowland/") ? `${root}/packages${p}` : p.startsWith("/x/") ? here + p.slice(3) : null;
  const head = { "Content-Type": type(p), "Cross-Origin-Embedder-Policy": "require-corp", "Cross-Origin-Opener-Policy": "same-origin" };
  try { const body = p === "/" ? page_html : await readFile(file); await new Promise(f => setTimeout(f, 20)); r.writeHead(200, head).end(body); } catch { r.writeHead(404, head).end(); }
}).listen(0, "127.0.0.1", async () => {
  const browser = await pw[process.argv[2]].launch();
  let failed = 0;
  const open = async () => {
    const page = await browser.newPage();
    page.on("pageerror", (e) => console.log("pageerror", String(e)));
    page.on("crash", () => console.log("PAGE CRASHED"));
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.waitForFunction(() => globalThis.runCase, null, { timeout: 60000 });
    return page;
  };
  let page = await open();
  const names = await page.evaluate(() => names);
  for (const name of names.filter((n) => n.includes(process.argv[3] ?? ""))) {
    if (process.argv[2] === "webkit") { await page.close(); page = await open(); }
    const r = await page.evaluate((n) => runCase(n), name);
    if (!r.ok) failed++;
    console.log(`${r.ok ? "ok  " : "FAIL"} ${name.padEnd(32)} ${String(r.took).padStart(6)} ms  close ${r.closed ?? "-"}  ${r.text}`);
  }
  await browser.close(); process.exit(failed ? 1 : 0);
});
