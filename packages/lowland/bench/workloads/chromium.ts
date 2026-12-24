// SPDX-License-Identifier: MIT

// Times a page in Chromium: loading it to a usable shell, and its traffic with
// a server in the guest. run.ts starts it.

import { createReadStream, statSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire, stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Sample } from "./host.ts";
import { type NativeOptions, serveNative } from "./native.ts";

const task = JSON.parse(process.argv[2]!) as {
  browsers: string;
  disk: string;
  packages: string;
  options: NativeOptions;
  boot: boolean;
  http: boolean;
  /** Shell workloads to run in the page as well. */
  names: string[];
};
process.env.PLAYWRIGHT_BROWSERS_PATH = task.browsers;
process.env.PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS = "1";
// The browser tests own the dependency.
const { chromium } = createRequire(new URL("../../../browser-tests/package.json", import.meta.url))(
  "@playwright/test",
);

const lowland = fileURLToPath(new URL("../..", import.meta.url));
const types: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".wasm": "application/wasm",
};
const host = stripTypeScriptTypes(await readFile(new URL("host.ts", import.meta.url), "utf8"));
const files = `${task.options.inputs}/www`;

function resolve(path: string) {
  if (path === "/") return fileURLToPath(new URL("page.html", import.meta.url));
  if (path === "/workloads.sh") return fileURLToPath(new URL("workloads.sh", import.meta.url));
  if (path === "/disk.erofs") return task.disk;
  if (path.startsWith("/lowland/")) return join(lowland, path.slice("/lowland/".length));
  if (path.startsWith("/apk/")) return task.packages + path.slice("/apk".length);
  if (path.startsWith("/www/")) return files + path.slice("/www".length);
  return undefined;
}

const server = createServer((request, response) => {
  const path = new URL(request.url!, "http://localhost").pathname;
  const file = path.includes("..") ? undefined : resolve(path);
  const headers = {
    "Content-Type": types[path === "/" ? ".html" : extname(path)] ?? "application/octet-stream",
    "Cross-Origin-Embedder-Policy": "require-corp",
    "Cross-Origin-Opener-Policy": "same-origin",
    // As a deployed site's hashed assets are, so a second visit is warm.
    "Cache-Control": path.startsWith("/lowland/") ? "max-age=31536000, immutable" : "no-store",
  };
  if (path === "/host.js")
    return void response.writeHead(200, { ...headers, "Content-Type": types[".js"] }).end(host);
  try {
    const { size } = statSync(file!);
    response.writeHead(200, { ...headers, "Content-Length": size });
    createReadStream(file!).pipe(response);
  } catch {
    response.writeHead(404).end();
  }
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;

const profile = await mkdtemp(join(tmpdir(), "bench-chromium-"));
const context = await chromium.launchPersistentContext(profile, {
  channel: "chromium",
  headless: true,
});
const samples: Sample[] = [];
const native: Sample[] = [];
const notes: Record<string, unknown> = { browser: context.browser()?.version() };
let micro: Record<string, string> = {};
const wall = () => performance.timeOrigin + performance.now();
try {
  const page = await context.newPage();
  page.on("pageerror", (error: Error) => console.error(error));
  if (task.boot) {
    // V8 keeps optimized code after it has run, so the second visit makes the
    // cache and later ones have it.
    for (let i = 0; i < 5; i++) {
      await page.goto("about:blank");
      const start = wall();
      await page.goto(`${url}#boot`);
      const { ms, phases } = await page.evaluate(
        "new Promise(function wait(done, fail) { window.booted ? window.booted.then(done, fail) : setTimeout(wait, 20, done, fail) })",
      );
      if (i === 0) samples.push({ name: "boot-chromium-cold", start, ms });
      if (i > 1) samples.push({ name: "boot-chromium-warm", start, ms });
      notes[`phases${i}`] = phases.map(Math.round);
      await page.waitForTimeout(1000);
    }
  }
  if (task.http || task.names.length) {
    await page.goto(url);
    await page.waitForFunction("window.workloads");
    await page.evaluate("window.workloads.system(4)");
    if (task.names.length) {
      const result = await page.evaluate(
        `window.workloads.script(2, ${JSON.stringify(task.names)})`,
      );
      samples.push(...result.samples);
      micro = result.micro;
    }
    if (task.http) {
      samples.push(
        ...(await page.evaluate(`window.workloads.http(${JSON.stringify(task.options.packages)})`)),
      );
      const port = 30_000 + (process.pid % 10_000);
      const other = await serveNative(task.options, port);
      native.push(
        ...(await page.evaluate(`window.workloads.nativeHttp("http://127.0.0.1:${port}")`)),
      );
      other.kill();
    }
  }
} finally {
  await context.close();
  await rm(profile, { recursive: true, force: true });
}
const named = (list: Sample[]) =>
  list.map((sample) => ({ ...sample, name: `${sample.name.replace(/-chromium/, "")} (Chromium)` }));
console.log(JSON.stringify({ samples: named(samples), native: named(native), micro, notes }));
process.exit(0);
