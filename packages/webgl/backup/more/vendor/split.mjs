// split.mjs READABLE.mjs OUT_DIR HOST_DIR EMSCRIPTEN
// Cuts emcc's readable output into the part that is Emscripten's (emscripten-gl.js)
// and the part that is ours, dropping the runtime and the wasm module.
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
const [input, out, host, emscripten] = process.argv.slice(2);
const acorn = createRequire(emscripten + "/")("acorn");
const text = readFileSync(input, "utf8");
const begin = text.indexOf("// Begin JS library code"), end = text.indexOf("// End JS library code");
const library = text.slice(begin, end);
const ours = new Set();
globalThis.addToLibrary = (o) => {
  for (const key of Object.keys(o)) if (!key.includes("__deps") && !key.includes("__postset")) ours.add(key[0] === "$" ? key.slice(1) : "_" + key);
};
for (const f of ["decode.gen.js", "lowland-gl.js"]) (0, eval)(readFileSync(`${host}/${f}`, "utf8"));
const parse = (code) => acorn.parse(code, { ecmaVersion: "latest", sourceType: "module" });
const items = [];
for (const node of parse(library).body) {
  const names = node.type === "VariableDeclaration" ? node.declarations.map((d) => d.id.name)
    : node.id ? [node.id.name] : [];
  const refs = new Set();
  const walk = (n) => {
    if (!n || typeof n !== "object") return;
    if (Array.isArray(n)) return n.forEach(walk);
    if (n.type === "Identifier") refs.add(n.name);
    if (n.type === "MemberExpression") { walk(n.object); if (n.computed) walk(n.property); return; }
    if (n.type === "Property") { if (n.computed) walk(n.key); walk(n.value); return; }
    for (const k in n) if (k !== "type" && k !== "start" && k !== "end") walk(n[k]);
  };
  walk(node);
  if (names.length && names.every((n) => /^HEAP/.test(n))) continue; // views come from the factory
  items.push({ code: library.slice(node.start, node.end), names, refs, ours: names.some((n) => ours.has(n)) });
}
const by_name = new Map(items.flatMap((i) => i.names.map((n) => [n, i])));
const keep = new Set();
const visit = (i) => { if (keep.has(i)) return; keep.add(i); for (const r of i.refs) if (by_name.has(r)) visit(by_name.get(r)); };
visit(by_name.get("lg")); visit(by_name.get("lg_decode"));
for (const i of items) if (!i.names.length && !/Module/.test(i.code)) visit(i);
const theirs = items.filter((i) => keep.has(i) && !i.ours), mine = items.filter((i) => keep.has(i) && i.ours);
const back = new Set(theirs.flatMap((i) => [...i.refs].filter((r) => by_name.get(r)?.ours)));
const defined = new Set(theirs.flatMap((i) => i.names));
const uses = [...new Set(mine.flatMap((i) => [...i.refs]))].filter((n) => defined.has(n));
const globals = [...new Set(theirs.flatMap((i) => [...i.refs]))].filter((r) => /^(HEAP|_malloc|_free|wasm|Module|abort|err$|out$|stack|run|ABORT)/.test(r) && !by_name.has(r));
console.log({ dropped: items.filter((i) => !keep.has(i)).flatMap((i) => i.names), back: [...back], globals, uses: uses.length, theirs: theirs.length, mine: mine.length });
// GLctx is assigned inside the library, so it is read through a getter.
const js = `// SPDX-License-Identifier: MIT
// Copyright 2010 The Emscripten Authors
// Generated from Emscripten 6.0.9 by update.sh. Do not edit.
export default function emscriptenGL(buffer, _malloc, ${[...back].join(", ")}) {
const Module = {}, err = console.error.bind(console), abort = (what) => { throw new Error(what); };
const HEAP8 = new Int8Array(buffer), HEAPU8 = new Uint8Array(buffer), HEAP16 = new Int16Array(buffer), HEAPU16 = new Uint16Array(buffer);
const HEAP32 = new Int32Array(buffer), HEAPU32 = new Uint32Array(buffer), HEAPF32 = new Float32Array(buffer);
${theirs.map((i) => i.code).join("\n\n")}
return { ${uses.map((n) => n === "GLctx" ? "get GLctx() { return GLctx; }" : n).join(", ")} };
}
`;
writeFileSync(`${out}/emscripten-gl.js`, js);
const local = mine.map((i) => i.code).join("\n\n");
writeFileSync(`${out}/lowland-gl.mjs`, `import emscriptenGL from "./emscripten-gl.js";
export default async function create() {
const buffer = new ArrayBuffer(64 << 20);
const HEAPU8 = new Uint8Array(buffer), HEAP32 = new Int32Array(buffer), HEAPU32 = new Uint32Array(buffer), HEAPF32 = new Float32Array(buffer), HEAPF64 = new Float64Array(buffer);
let top = 1024;
const _malloc = (size) => { const at = top; top = (top + size + 15) & ~15; if (top > buffer.byteLength) throw new RangeError("GL heap is full"); return at; };
const library = emscriptenGL(buffer, _malloc, ${[...back].map((n) => `(...a) => ${n}(...a)`).join(", ")});
const { ${uses.filter((n) => n !== "GLctx").join(", ")} } = library;
${local.replace(/\bGLctx\b/g, "library.GLctx")}
return { lg };
}
`);
