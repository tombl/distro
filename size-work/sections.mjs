import { readFileSync } from "node:fs";
const load = (k) => JSON.parse(new TextDecoder().decode(WebAssembly.Module.customSections(new WebAssembly.Module(readFileSync(`/tmp/k/${k}/vmlinux.wasm`)), ".linux.sections")[0]));
const [a, ...rest] = process.argv.slice(2);
const base = load(a);
for (const k of rest) { const s = load(k); console.log(k, Object.keys({ ...base, ...s }).filter((n) => base[n]?.[1] !== s[n]?.[1]).map((n) => `${n}: ${base[n]?.[1]} -> ${s[n]?.[1]}`)); }
