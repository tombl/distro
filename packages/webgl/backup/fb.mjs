import { createRequire } from "node:module";
const r = createRequire("/home/user/workspace/repo/packages/browser-tests/package.json");
const pw = createRequire(r.resolve("@playwright/test"))("playwright");
const b = await pw.chromium.launch({ executablePath: "/home/user/.agent-browser/browsers/chrome-159.0.8154.112/chrome", args: ["--enable-unsafe-swiftshader","--use-angle=swiftshader","--ignore-gpu-blocklist","--no-sandbox"] });
for (const port of process.argv.slice(2)) { const p = await b.newPage(); await p.goto(`http://localhost:${port}/?bare&vsync=0`);
await p.waitForFunction(() => globalThis.ready === true, null, { timeout: 30000 });
console.log(port, await p.evaluate(async () => {
  const pixel = () => { const gl = document.querySelector("#screen").getContext("webgl2"), v = new Uint8Array(4); gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.readPixels(5, 5, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, v); return [...v].join(); };
  const out = [];
  let calls = 0; const show = lg.show_picture; lg.show_picture = (...a) => { calls++; return show.apply(lg, a); };
  out.push(await sh("cat /sys/class/graphics/fb0/state /sys/class/graphics/fb0/blank 2>&1 | tr '\\n' ' '"));
  await sh("echo 0 > /sys/class/graphics/fb0/blank; yes | tr '\\n' 'y' | head -c 3686400 > /dev/fb0"); await new Promise((f) => setTimeout(f, 700));
  out.push(`after unblank and write: pictures ${calls}, pixel ${pixel()} (0x79 = 121)`);
  const data = new Uint8ClampedArray(8 * 8 * 4).fill(200); lg.show_picture({ width: 8, height: 8, data }, { x: 0, y: 0, width: 8, height: 8 }); out.push(`direct picture: ${pixel()}`);
  const x = await run("contexts", "", ["2", "100"]); out.push(x.output.trim() + JSON.stringify(x.status)); lg.show_picture({ width: 8, height: 8, data }, { x: 0, y: 0, width: 8, height: 8 }); out.push(`picture after GL programs: ${pixel()}`);
  return out.join("\n  "); }).catch((e) => e.message)); await p.close(); }
await b.close();
