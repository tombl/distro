// node --no-liftoff --no-wasm-lazy-compilation --perf-basic-prof code.mjs X : optimized machine code size, all functions
import fs from "node:fs"; const m = new WebAssembly.Module(fs.readFileSync(process.argv[2]));
const f = `/tmp/perf-${process.pid}.map`; let hot = 0, cold = 0, n = 0;
for (const l of fs.readFileSync(f, "utf8").split("\n")) { const [, s, ...name] = l.split(" "); const N = name.join(" "); if (!/wasm-function|resume\.|turbofan/.test(N) || /Import|wrapper/i.test(N)) continue; n++; if (/resume\./.test(N)) cold += parseInt(s, 16); else hot += parseInt(s, 16); }
console.log(process.argv[2].split("/").pop(), "functions", n, "hot", hot, "cold", cold); fs.rmSync(f); globalThis.m = m;
