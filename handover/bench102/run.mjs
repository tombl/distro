// run.mjs <engine> <rounds> [rss] ; from the bench102 checkout. Appends to /tmp/bench102.jsonl
import { appendFileSync, copyFileSync, createReadStream, readFileSync, statSync } from "node:fs"; import { spawn } from "node:child_process"; import { createServer } from "node:http"; import { createRequire } from "node:module";
const [engine, rounds, mode = "all"] = process.argv.slice(2);
const dir = new URL(".", import.meta.url).pathname, root = process.cwd(), image = process.env.IMAGE;
const src = readFileSync(dir + "scenario.js", "utf8"); const REV = { base: "#396bee58", new: "#e423d68d" };
const srv = spawn("node", ["server.js"], { cwd: root + "/packages/browser-tests", stdio: ["ignore", "pipe", "inherit"] });
const url = await new Promise((r) => srv.stdout.on("data", (d) => { const m = /http:\S+/.exec(d); if (m) r(m[0]); }));
const disk = createServer((q, r) => { r.writeHead(200, { "Content-Length": statSync(image).size, "Access-Control-Allow-Origin": "*", "Cross-Origin-Resource-Policy": "cross-origin" }); createReadStream(image).pipe(r); });
await new Promise((r) => disk.listen(0, "127.0.0.1", r)); const diskUrl = `http://127.0.0.1:${disk.address().port}/`;
process.on("exit", () => srv.kill());
let answers;
for (let round = 0; round < Number(rounds); round++) for (const build of process.env.BUILD ? [process.env.BUILD] : round % 2 ? ["new", "base"] : ["base", "new"]) {
  copyFileSync(`${dir}vmlinux-${build}.wasm`, root + "/packages/lowland/vmlinux.wasm");
  let r, rss;
  if (engine === "node") {
    const code = `${src}; const lib = { ...await import(${JSON.stringify(root + "/packages/lowland/dist/machine/index.js")}), ...await import(${JSON.stringify(root + "/packages/lowland/dist/guest/index.js")}) };
      const fs = await import("node:fs"); const bytes = new Uint8Array(fs.readFileSync(${JSON.stringify(image)}));
      const r = await scenario(lib, bytes, "${mode}"); r.rss = Number(/VmHWM:\\s+(\\d+)/.exec(fs.readFileSync("/proc/self/status", "utf8"))[1]) / 1024; console.log(JSON.stringify(r)); process.exit(0)`;
    const c = spawn("node", ["-e", code], { stdio: ["ignore", "pipe", "inherit"] });
    let s = ""; for await (const d of c.stdout) s += d; r = JSON.parse(s);
  } else {
    const pw = createRequire(root + "/packages/browser-tests/package.json")("@playwright/test");
    const b = await pw[engine].launch({ env: { ...process.env, MOZ_DISABLE_CONTENT_SANDBOX: "1" } });
    const p = await b.newPage(); p.on("pageerror", (e) => console.error(String(e)));
    await p.goto(url); await p.waitForFunction(() => typeof globalThis.bootSmoke === "function");
    r = await p.evaluate(`(async () => { ${src}; const lib = { ...await import("lowland/machine"), ...await import("lowland/guest") };
      const bytes = new Uint8Array(await (await fetch("${diskUrl}")).arrayBuffer()); return scenario(lib, bytes, "${mode}"); })()`);
    await b.close();
  }
  if (mode !== "rss") { if (!process.env.BUILD && !r.kernel.startsWith(REV[build])) throw new Error("wrong kernel " + r.kernel); const a = JSON.stringify(r.answers); answers ??= a; if (a !== answers) throw new Error("answers differ: " + a); }
  appendFileSync("/tmp/bench102.jsonl", JSON.stringify({ engine, mode, round, build, load: Number(readFileSync("/proc/loadavg", "utf8").split(" ")[0]), ...r }) + "\n");
  console.log(engine, mode, round, build, r.boot.toFixed(0), r.kernel ?? "");
}
srv.kill(); process.exit(0);
