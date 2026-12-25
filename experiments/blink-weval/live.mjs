// The whole loop on one live instance: interpret, dump memory, `weval chunk`, load the chunk, run it.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { load, init, run, names, syms, base, OUT } from "./lib.mjs";
const [variant = "core", only] = process.argv.slice(2), v = `${OUT}/${variant}`;
const x = load(`${v}.wasm`); init(x); x.hooks(1);
const flat = variant === "flat";
// Stock Blink can't read flat memory: nothing to interpret, no SSE, and no recorded jumps.
const list = only?.split(",") ?? names.filter((n) => !flat || !["matmul", "vm"].includes(n));
const before = flat ? {} : Object.fromEntries(list.map((n) => [n, run(x, n, 3)]));
if (!flat && list.includes("vm")) { x.hooks(0); run(x, "vm", 1); x.hooks(1); }  // records where its indirect jump goes
for (const n of list) x.request(syms[n].addr - base, syms[n].addr - base, syms[n].size);
let t = performance.now(); const lap = () => { const u = performance.now(), d = u - t; t = u; return d.toFixed(0) + " ms"; };
writeFileSync(`${v}.mem`, new Uint8Array(new Uint8Array(x.memory.buffer))); const dump = lap();
console.log(execFileSync(process.env.WEVAL ?? "weval", ["chunk", "-i", `${v}.linked.wasm`, "--memory", `${v}.mem`, "-o", `${v}.chunk.wasm`, "--addresses", `${v}.addrs`, "--show-stats"], { env: { RUST_LOG: "weval=warn" }, encoding: "utf8" }).split("\n").filter((l) => /specialized/.test(l)).join("\n"));
const spec = lap(), bytes = readFileSync(`${v}.chunk.wasm`), at = new Uint32Array(new Uint8Array(readFileSync(`${v}.addrs`)).buffer);
const table = x.__indirect_function_table, slot = table.grow(at.length);
const module = new WebAssembly.Module(bytes); const compile = lap();
const env = { memory: x.memory, __indirect_function_table: table, __table_base: new WebAssembly.Global({ value: "i32" }, slot) };
new WebAssembly.Instance(module, { env });
at.forEach((p, i) => new Uint32Array(x.memory.buffer, p, 1).set([slot + i]));
console.log(`memory ${x.memory.buffer.byteLength >> 20} MB, dump ${dump}, weval ${spec}, chunk ${bytes.length} bytes, compile ${compile}, functions ${at.length}`);
for (const n of list) { const r = run(x, n, 21), b = before[n]; console.log(n.padEnd(8), (b?.ms ?? NaN).toFixed(2).padStart(9), r.ms.toFixed(2).padStart(8), b ? `${(b.ms / r.ms).toFixed(1)}x ${b.answer === r.answer ? "ok" : "WRONG"}` : r.answer.slice(0, 30), "interpreted", r.steps); }
