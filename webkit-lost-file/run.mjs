// node run.mjs SECONDS BROWSERS HOGS QUERY   e.g. node run.mjs 150 8 0 'body=file&wait=0'
// Loads /page in new tabs of Playwright's WebKit and counts what happens. Run where @playwright/test resolves.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { server } from "./server.mjs";
const { webkit } = createRequire(process.cwd() + "/packages/browser-tests/package.json")("@playwright/test");
const [, , seconds, browsers, hogs, query] = process.argv;
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://localhost:${server.address().port}`;
const burners = Array.from({ length: Number(hogs) }, () => spawn(process.execPath, ["-e", "for(;;);"]));
const count = { loads: 0, ok: 0, hung: 0, error: 0, wrong: 0 };
const notes = {};
const note = (m) => (notes[m] = (notes[m] ?? 0) + 1);
const clean = (m) => m.replace(/\s+/g, " ").replaceAll(base, "").slice(0, 200);
let version;
const end = Date.now() + Number(seconds) * 1000;
async function client(id) {
  while (Date.now() < end) {
    const dir = mkdtempSync(tmpdir() + "/lost-file-");
    let context;
    try {
      context = await webkit.launchPersistentContext(dir);
      const setup = await context.newPage();
      version ??= await setup.evaluate(() => navigator.userAgent);
      await setup.goto(`${base}/?manual&${query}`, { timeout: 60000 });
      await setup.waitForFunction(() => document.title === "ready", null, { timeout: 60000 });
      for (let i = 0; i < 100 && Date.now() < end; i++) {
        const page = await context.newPage();
        const seen = [];
        page.on("requestfailed", (r) => seen.push("requestfailed: " + r.failure()?.errorText));
        count.loads++;
        try {
          await page.goto(base + "/page", { timeout: 20000 });
          const text = await page.evaluate(() => document.body.textContent.slice(0, 11));
          if (text === "stored page") count.ok++;
          else { count.wrong++; note("got " + JSON.stringify(text)); }
        } catch (error) {
          const kind = /Timeout/.test(error.message) ? "hung" : "error";
          count[kind]++;
          note(`${kind}: ${clean(error.message)} | ${seen.join("; ")}`);
          if (process.env.VERBOSE) console.error(`FAIL ${new Date().toISOString()} client ${id} ${kind}`);
        }
        await page.close();
      }
    } catch (error) { note("setup: " + clean(error.message)); }
    await context?.close().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
}
await Promise.all(Array.from({ length: Number(browsers) }, (_, id) => client(id)));
burners.forEach((b) => b.kill());
server.close();
console.log(JSON.stringify({ query, version, ...count, notes }));
process.exit();
