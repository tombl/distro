import { createRequire } from "node:module";
const r = createRequire("/home/user/workspace/repo/packages/browser-tests/package.json");
const pw = createRequire(r.resolve("@playwright/test"))("playwright");
const b = await pw.chromium.launch({ executablePath: "/home/user/.agent-browser/browsers/chrome-159.0.8154.112/chrome", args: ["--enable-unsafe-swiftshader","--use-angle=swiftshader","--ignore-gpu-blocklist","--no-sandbox"] });
for (const kb of process.argv.slice(3)) { const p = await b.newPage(); await p.goto(`http://localhost:${process.argv[2]}/?bare&vsync=0`); await p.waitForFunction(()=>globalThis.ready===true); const o = await p.evaluate(async kb=>{ const x = await run("contexts","",["1",kb]); return JSON.stringify(x)+(await sh("dmesg | tail -3")); }, kb); console.log(kb, o.slice(0,600)); await p.close(); }
await b.close();
