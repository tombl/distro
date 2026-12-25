// Why TypeScript is slow in the guest:
//   DEMO=PATH/lowland-vscode node typescript.mjs chromium|firefox [ROUNDS] [quick]
// The same TypeScript checks the same files here and in the guest, with and
// without V8's compilers. V8 in the guest has an interpreter and TurboFan, but
// neither Sparkplug nor Maglev. ms for each round, in one process.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { open } from "./lib.mjs";
const [engine = "chromium", rounds = "5", quick] = process.argv.slice(2);
const ts = createRequire(import.meta.url).resolve("typescript");
const check = fileURLToPath(new URL("check.cjs", import.meta.url));
const native = [
  ["everything", []],
  ["TurboFan and interpreter, as the guest", ["--no-sparkplug", "--no-maglev"]],
  ["interpreter only", ["--no-sparkplug", "--no-maglev", "--no-opt"]],
];
for (const [name, flags] of quick ? native.slice(0, 1) : native) {
  const { stdout, stderr } = spawnSync(process.execPath, [...flags, check, ts, rounds], { encoding: "utf8" });
  console.log("native,", name + ":", stdout.trim() || stderr);
}
const { browser, run, put } = await open(engine);
await put("/tmp/check.cjs", readFileSync(check, "utf8"));
const lib = "/usr/lib/code/extensions/node_modules/typescript/lib/typescript.js";
const versions = await run(`node -p 'process.version+require("${lib}").version'`);
console.log("guest:", versions.match(/v[\d.]+$/)?.[0], "here:", process.version + createRequire(import.meta.url)(ts).version);
const guest = [["everything it has", ""], ["interpreter only", "--no-opt"]];
for (const [name, flags] of quick ? guest.slice(0, 1) : guest)
  console.log("guest,", name + ":", (await run(`node ${flags} /tmp/check.cjs ${lib} ${rounds}`, 1_200_000)).match(/\{"load.*\}/)?.[0]);
await browser.close();
process.exit();
