// usage: e2e.mjs <node|chromium|firefox|webkit> <perf|sleep> <base|new>...
import { copyFileSync, readFileSync, rmSync, writeFileSync } from "node:fs"; import { spawn } from "node:child_process"; import { createRequire } from "node:module";
const [engine, mode, ...builds] = process.argv.slice(2);
const dir = new URL(".", import.meta.url).pathname, root = process.cwd();
const src = readFileSync(dir + "guest.js", "utf8");
const srv = spawn("node", ["server.js"], { cwd: root + "/packages/browser-tests", stdio: ["ignore", "pipe", "inherit"] });
const url = await new Promise((r) => srv.stdout.on("data", (d) => { const m = /http:\S+/.exec(d); if (m) r(m[0]); }));
const med = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];
const all = {};
for (const build of builds) {
  const [kernel, host] = build.split("+"); const pk = root + "/packages/lowland/"; copyFileSync(`${dir}wasm.${host}.js`, pk + "dist/machine/wasm.js"); rmSync(pk + "vmlinux.wasm", { force: true }); copyFileSync(`${dir}vmlinux-${kernel}.wasm`, pk + "vmlinux.wasm"); rmSync("/tmp/slept", { force: true });
  let out;
  if (engine === "node") {
    const code = `${src}; const lib = { ...await import(${JSON.stringify(root + "/packages/lowland/dist/machine/index.js")}), ...await import(${JSON.stringify(root + "/packages/lowland/dist/guest/index.js")}) };
      const bytes = new Uint8Array(await (await fetch("${url}/rootfs.erofs")).arrayBuffer());
      const fs = await import("node:fs"); console.log(JSON.stringify(await scenario(lib, bytes, "${mode}", async () => fs.writeFileSync("/tmp/slept", "")))); process.exit(0)`;
    const c = spawn("node", ["-e", code], { env: { ...process.env, MOZ_DISABLE_CONTENT_SANDBOX: "1", ...(mode === "sleep" ? { LD_PRELOAD: dir + "jump.so" } : {}) }, stdio: ["ignore", "pipe", "inherit"] });
    let s = ""; for await (const d of c.stdout) s += d; out = JSON.parse(s);
  } else {
    const pw = createRequire(root + "/packages/browser-tests/package.json")("@playwright/test");
    const b = await pw[engine].launch({ env: { ...process.env, MOZ_DISABLE_CONTENT_SANDBOX: "1", ...(mode === "sleep" ? { LD_PRELOAD: dir + "jump.so" } : {}) } });
    const p = await b.newPage(); p.on("pageerror", (e) => console.error(String(e)));
    await p.exposeFunction("fallAsleep", () => writeFileSync("/tmp/slept", ""));
    await p.goto(url); await p.waitForFunction(() => typeof globalThis.bootSmoke === "function");
    out = await p.evaluate(`(async () => { ${src}; const lib = { ...await import("lowland/machine"), ...await import("lowland/guest") };
      const bytes = new Uint8Array(await (await fetch("/rootfs.erofs")).arrayBuffer()); return scenario(lib, bytes, "${mode}", () => fallAsleep()); })()`);
    await b.close();
  }
  if (mode === "work") for (const k in out) (all[k.padEnd(6) + build] ??= []).push(out[k]);
  else if (mode === "perf") (all[build] ??= []).push(med(out)); else console.log(engine, build, JSON.stringify(out));
}
for (const [k, a] of Object.entries(all)) console.log(engine, k, mode === "work" ? "ms" : "ns per syscall", med(a).toFixed(0), "[" + Math.min(...a).toFixed(0) + "–" + Math.max(...a).toFixed(0) + "]", "n=" + a.length);
rmSync("/tmp/slept", { force: true }); srv.kill(); process.exit(0);
