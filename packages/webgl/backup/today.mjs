import { createRequire } from "node:module";
const r = createRequire("/home/user/workspace/repo/packages/browser-tests/package.json");
const pw = createRequire(r.resolve("@playwright/test"))("playwright");
const [port, kind] = process.argv.slice(2);
const b = await pw.chromium.launch({ executablePath: "/home/user/.agent-browser/browsers/chrome-159.0.8154.112/chrome", args: ["--enable-unsafe-swiftshader","--use-angle=swiftshader","--ignore-gpu-blocklist","--no-sandbox"] });
const p = await b.newPage(); p.on("pageerror", (e) => console.log("pageerror", e.message));
await p.goto(`http://localhost:${port}/?bare&vsync=0`);
await p.waitForFunction(() => globalThis.ready === true, null, { timeout: 30000 }).catch((e) => console.log(e.message));
console.log(await p.evaluate(async (kind) => {
  const out = [];
  const go = async (...a) => { const x = await run(...a); out.push(`$ ${a[0]} ${(a[2] ?? []).join(" ")}`, x.output.trim().split("\n").filter((l) => !/EGL_STATS|^(GL_|.*shader info)/.test(l)).join("\n"), `-> ${JSON.stringify(x.status)}`); };
  out.push(await sh("uname -a; ls /dev/dri /dev/fb0 /dev/udmabuf 2>&1; dmesg | grep -iE 'virtio_gpu|virtgpu|drm' | head -5"));
  out.push("fb0: " + await sh("cat /sys/class/graphics/fb0/virtual_size /sys/class/graphics/fb0/bits_per_pixel | tr '\\n' ' '; yes | tr '\\n' 'y' | head -c 1024000 > /dev/fb0; echo wrote $?"));
  await new Promise((f) => setTimeout(f, 800));
  const gl = document.querySelector("#screen").getContext("webgl2"), px = new Uint8Array(4), c = document.querySelector("#screen");
  const grab = new OffscreenCanvas(c.width, c.height).getContext("2d"); grab.drawImage(c, 0, 0);
  out.push(`canvas ${c.width}x${c.height}, pixel (10,10) = ${[...grab.getImageData(10, 10, 1, 1).data]}, (10,${c.height - 10}) = ${[...grab.getImageData(10, c.height - 10, 1, 1).data]}`);
  if (kind === "exact") { await go("contexts", "", ["1", "0"]); }
  else { await go("bench-old"); await go("share-old", "", ["2", "200"]); await go("contexts", "", ["8", "1024"]); await go("leak"); await go("isolation"); await go("es2gears", "WIDTH=300,HEIGHT=300,FRAMES=1500"); }
  out.push(await sh("dmesg | grep -iE 'ERROR|BUG|WARN|Oops' | sort | uniq -c | head"));
  return out.join("\n");
}, kind).catch((e) => "FAILED " + e.message));
await b.close();
