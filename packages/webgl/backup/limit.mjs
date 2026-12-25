// node limit.mjs BROWSER : the page refuses a heap (simulated), then as many real contexts as fit; then the tests
import { createRequire } from "node:module";
const require = createRequire("/home/user/workspace/repo/packages/browser-tests/package.json");
const pw = createRequire(require.resolve("@playwright/test"))("playwright");
const [name, step] = process.argv.slice(2);
const options = name === "firefox" ? { headless: !process.env.DISPLAY, firefoxUserPrefs: { "webgl.force-enabled": true, "webgl.disabled": false, "webgl.forbid-software": false, "gfx.webrender.software": true } }
  : name === "chromium" ? { executablePath: "/home/user/.agent-browser/browsers/chrome-159.0.8154.112/chrome", args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--ignore-gpu-blocklist", "--no-sandbox"] } : {};
const browser = await pw[name].launch(options);
const page = await browser.newPage();
page.on("pageerror", (e) => console.log("pageerror", e.message));
page.on("crash", () => console.log("PAGE CRASHED"));
page.on("console", (m) => { if (/ERROR|virtio|drm|panic/i.test(m.text())) console.log("console", m.text().slice(0, 200)); });
await page.goto(`http://localhost:${process.env.GLPORT ?? 8094}/?bare&vsync=0`);
await page.waitForFunction(() => globalThis.ready === true, null, { timeout: 60000 });
console.log(name, browser.version());
console.log(await page.evaluate(async (step) => {
  const out = [], line = (r) => out.push("  " + r.output.trim().split("\n").filter((l) => !/EGL_STATS/.test(l)).join("\n  "));
  globalThis.thrown = []; globalThis.heaps = [];
  const make = lg.create;
  lg.create = (...a) => { try { const c = make.apply(lg, a); if (!a.length) heaps.push(new WeakRef(c.heap.buffer ?? c.heap)); return c; } catch (e) { thrown.push(`${e.name}: ${e.message}`); throw e; } };
  if (step === "refuse") {
    const Real = ArrayBuffer; let left = 5;
    globalThis.ArrayBuffer = new Proxy(Real, { construct(t, a) { if (a[0] >= 40 << 20 && left-- <= 0) throw new RangeError("refused by the test"); return Reflect.construct(t, a); } });
    out.push("the page refuses the 6th heap:"); line(await run("contexts", "", ["8", "1024"]));
    out.push(`page saw: ${thrown.join(", ")}`);
    globalThis.ArrayBuffer = Real;
    out.push("allowed again:"); line(await run("contexts", "", ["8", "1024"]));
    out.push("leak:"); line(await run("leak"));
    out.push("isolation:"); line(await run("isolation"));
    out.push("share 4:"); line(await run("share", "", ["4", "100"]));
    out.push("kernel log:\n" + (await sh("dmesg | grep -iE 'virtio_gpu|drm|response' | tail -6")));
  } else if (step === "churn") {
    await run("contexts", "", ["1", "0"]);
    out.push("300 programs one after another, 1 MB each, no forced collection:");
    out.push(await sh("for i in $(seq 300); do /tmp/contexts 1 1024 2>&1; done | sort | uniq -c"));
    out.push(`page saw ${thrown.length} errors; heaps made ${heaps.length}, alive now ${heaps.filter((h) => h.deref()).length}`);
  } else {
    const batches = Number(step);
    out.push(`${batches} programs with 200 contexts each:`);
    await run("contexts", "", ["1", "0"]);
    out.push(await sh(`for i in $(seq ${batches}); do (/tmp/contexts 200 0 ${batches * 3 + 4} 2>&1; echo "program $i: status $?") & sleep 3; done; wait; dmesg | grep -v overlayfs | tail -12`));
    out.push(`page saw ${thrown.length} errors: ${[...new Set(thrown)].join(", ")}`);
    out.push("afterwards:"); line(await run("contexts", "", ["8", "1024"]));
  }
  return out.join("\n");
}, step).catch((e) => "FAILED " + e.message));
for (let i = 0; i < 3; i++) { await page.requestGC().catch(() => {}); await new Promise((r) => setTimeout(r, 700)); }
console.log('heaps made and still alive after every program exited:', await page.evaluate(() => `${heaps.length}, ${heaps.filter((h) => h.deref()).length}`).catch((e) => e.message));
await browser.close();
