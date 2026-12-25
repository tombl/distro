import { createServer } from "node:http";
import { readFile, readdir } from "node:fs/promises";
import { readFileSync, readdirSync } from "node:fs";
import { extname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createRequire } from "node:module";
const here = import.meta.dirname;
const require = createRequire(here + "/../packages/browser-tests/package.json");
export const pw = require("@playwright/test");
const types = { ".js": "text/javascript", ".html": "text/html", ".wasm": "application/wasm" };
const rootfs = process.env.LOWLAND_TEST_ASSETS + "/rootfs.erofs";
const page = (side) => `<!doctype html><meta charset=utf-8><script type=module>
import * as m from "/${side}/dist/machine/index.js"; import * as g from "/${side}/dist/guest/index.js";
import { scenarios } from "/scenarios.js";
const rootfs = new Uint8Array(await (await fetch("/rootfs.erofs")).arrayBuffer());
globalThis.s = scenarios({ ...m, ...g }, rootfs);
</script>`;
export async function serve() {
  const server = createServer(async (q, r) => {
    const p = new URL(q.url, "http://x").pathname;
    const h = { "Cross-Origin-Embedder-Policy": "require-corp", "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Resource-Policy": "same-origin" };
    try {
      if (q.headers["sec-fetch-dest"] === "document") await sleep(20);
      let body, type = types[extname(p)] ?? "application/octet-stream";
      const m = /^\/page\/(\w+)$/.exec(p);
      if (m) { body = page(m[1]); type = "text/html"; }
      else if (p === "/rootfs.erofs") body = await readFile(rootfs);
      else if (p === "/scenarios.js" || p.startsWith("/x/")) body = await readFile(here + p);
      else body = await readFile("/tmp/ab" + p);
      r.writeHead(200, { ...h, "Content-Type": type }).end(body);
    } catch { r.writeHead(404, h).end(); }
  });
  await new Promise((f) => server.listen(0, "127.0.0.1", f));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}
// Opens a page of one side; .call(name, ...args) runs a scenario function.
export async function open(engine, side, url, env = {}) {
  if (engine === "node") {
    const m = await import(`/tmp/ab/${side}/dist/machine/index.js`), g = await import(`/tmp/ab/${side}/dist/guest/index.js`);
    const { scenarios } = await import("./scenarios.js");
    const s = scenarios({ ...m, ...g }, new Uint8Array(await readFile(rootfs)));
    return { call: (n, ...a) => s[n](...a), close: async () => {}, errors: [] };
  }
  const browser = await pw[engine].launch({ env: { ...process.env, ...env } });
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("crash", () => errors.push("CRASH"));
  await page.goto(`${url}/page/${side}`);
  await page.waitForFunction(() => globalThis.s, null, { timeout: 60000 });
  return { page, browser, errors, call: (n, ...a) => page.evaluate(([n, a]) => globalThis.s[n](...a), [n, a]), close: () => browser.close() };
}
// What the web process with this HANG_ID holds.
export function web_process(id) {
  let best;
  for (const pid of readdirSync("/proc").filter((x) => /^\d+$/.test(x))) {
    try {
      if (!readFileSync(`/proc/${pid}/environ`, "latin1").includes(`HANG_ID=${id}\0`)) continue;
      const comm = readFileSync(`/proc/${pid}/comm`, "latin1").trim();
      const st = readFileSync(`/proc/${pid}/status`, "latin1");
      const get = (k) => Number(new RegExp(`^${k}:\\s+(\\d+)`, "m").exec(st)?.[1] ?? 0);
      const v = { pid: +pid, comm, rss: Math.round((get("RssAnon") + get("RssShmem")) / 1024), threads: get("Threads"), vsz: Math.round(get("VmSize") / 1048576) };
      if (/Web|web/.test(comm) && (!best || v.threads > best.threads)) best = v;
    } catch {}
  }
  return best;
}
export { sleep };
