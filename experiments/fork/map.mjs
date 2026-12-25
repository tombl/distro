import fs from "node:fs"; const m = new WebAssembly.Module(fs.readFileSync(process.argv[2]));
const f = `/tmp/perf-${process.pid}.map`; fs.copyFileSync(f, process.argv[3]); fs.rmSync(f); globalThis.m = m;
