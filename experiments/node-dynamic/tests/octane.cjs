// usage: node octane.cjs <octane checkout> [name...]
// Runs Octane's benchmarks and prints a score for each, higher is better.
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const [dir, ...only] = process.argv.slice(2);
const suites = {
  richards: ["richards"], deltablue: ["deltablue"], crypto: ["crypto"], raytrace: ["raytrace"],
  earley: ["earley-boyer"], regexp: ["regexp"], splay: ["splay"], navier: ["navier-stokes"],
  pdfjs: ["pdfjs"], gbemu: ["gbemu-part1", "gbemu-part2"], codeload: ["code-load"],
  box2d: ["box2d"], typescript: ["typescript", "typescript-input", "typescript-compiler"],
};
const load = (name) => vm.runInThisContext(fs.readFileSync(path.join(dir, `${name}.js`), "utf8"), name);
globalThis.print = () => {};
load("base");
const failed = [];
for (const [suite, files] of Object.entries(suites)) if (!only.length || only.includes(suite)) files.forEach(load);
vm.runInThisContext("BenchmarkSuite").config.doWarmup = undefined;
vm.runInThisContext("BenchmarkSuite").config.doDeterministic = undefined;
vm.runInThisContext("BenchmarkSuite").RunSuites({
  NotifyResult: (name, score) => console.log(`${name} ${score}`),
  NotifyError: (name, error) => (failed.push(name), console.log(`${name} FAILED ${error}`)),
  NotifyScore: (score) => console.log(`Octane ${score}`),
});
process.exitCode = failed.length ? 1 : 0;
