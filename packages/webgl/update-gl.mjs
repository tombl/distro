// Regenerates host/emscripten-gl.js, Emscripten's GL-to-WebGL2 functions as a
// plain module. Run it by hand to take a newer Emscripten, and review the diff:
//
//   node update-gl.mjs EMSCRIPTEN
//
// EMSCRIPTEN is a checkout of emscripten-core/emscripten after `npm ci`. Only
// its JavaScript preprocessor runs, so this needs no LLVM.
//
// It makes two changes to Emscripten's code, each time. The runtime and the
// WebAssembly module go away: a plain buffer is the heap. And use() swaps that
// buffer, because each guest context has a heap of its own.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const emscripten = resolve(process.argv[2]);
const acorn = createRequire(join(emscripten, "package.json"))("acorn");
const version = readFileSync(join(emscripten, "emscripten-version.txt"), "utf8").replace(/["\s]/g, "");
const wanted = readFileSync(new URL("host/decode.gen.js", import.meta.url), "utf8");
const own = readFileSync(new URL("host/lowland-gl.js", import.meta.url), "utf8");

// What host/ uses and does not define itself.
const defined = new Set([...own.matchAll(/^    (gl[A-Z]\w+)(?=[:(])/gm)].map(([, name]) => name));
const functions = [...new Set([...`${wanted}${own}`.matchAll(/\blib\.(gl[A-Z]\w+)/g)].map(([, n]) => n))]
  .filter((name) => !defined.has(name))
  .sort();
const helpers = ["GL", "getEmscriptenSupportedExtensions", "UTF8ToString", "stringToUTF8", "lengthBytesUTF8",
  "webglGetProgramUniformLocation"];

const directory = mkdtempSync(join(tmpdir(), "update-gl-"));
const settings = join(directory, "settings.json");
const output = join(directory, "output.js");
// Replaces the list of extensions, which host/lowland-gl.js provides.
writeFileSync(join(directory, "library.js"), `addToLibrary({
  $webglGetExtensions: () => get_extensions(),
});`);
writeFileSync(settings, JSON.stringify({
  JS_LIBRARIES: [join(directory, "library.js")],
  DEFAULT_LIBRARY_FUNCS_TO_INCLUDE: [...helpers.map((name) => `$${name}`), ...functions],
  WASM_EXPORTS: ["malloc", "memory"],
  SIDE_MODULE_IMPORTS: [],
  ALL_INCOMING_MODULE_JS_API: [],
  ASSERTIONS: 0,
  MIN_WEBGL_VERSION: 2,
  MAX_WEBGL_VERSION: 2,
  GL_ENABLE_GET_PROC_ADDRESS: 0,
  GL_SUPPORT_AUTOMATIC_ENABLE_EXTENSIONS: 1,
  ENVIRONMENT: ["web", "worker"],
  MODULARIZE: 1,
  EXPORT_ES6: 1,
}));
execFileSync(process.execPath, [join(emscripten, "tools/compiler.mjs"), settings, "-o", output], { stdio: "inherit" });
const text = readFileSync(output, "utf8");
rmSync(directory, { recursive: true });

const library = text.slice(text.indexOf("// Begin JS library code"), text.indexOf("// End JS library code"));
const parse = (code) => acorn.parse(code, { ecmaVersion: "latest", sourceType: "module" }).body;
const items = parse(library).map((node) => {
  const names = node.declarations?.map(({ id }) => id.name) ?? (node.id ? [node.id.name] : []);
  const uses = new Set();
  const walk = (value) => {
    if (Array.isArray(value)) value.forEach(walk);
    else if (value?.type === "Identifier") uses.add(value.name);
    else if (value?.type === "MemberExpression") walk([value.object, value.computed && value.property]);
    else if (value?.type === "Property") walk([value.computed && value.key, value.value]);
    else if (value && typeof value === "object") Object.values(value).forEach(walk);
  };
  walk(node);
  return { code: library.slice(node.start, node.end), names, uses };
});
const by_name = new Map(items.flatMap((item) => item.names.map((name) => [name, item])));
const kept = new Set();
const keep = (item) => {
  if (!item || kept.has(item)) return;
  kept.add(item);
  for (const name of item.uses) keep(by_name.get(name));
};
for (const name of [...helpers, ...functions.map((name) => `_${name}`)]) {
  if (!by_name.has(name)) throw new Error(`Emscripten has no ${name}`);
  keep(by_name.get(name));
}
// Statements that fill tables, but not those of the runtime.
for (const item of items) if (!item.names.length && !item.uses.has("Module")) keep(item);

const views = ["Int8", "Uint8", "Int16", "Uint16", "Int32", "Uint32", "Float32"]
  .map((type) => [type.replace(/^Int|^Uint|^Float/, (kind) => ({ Int: "HEAP", Uint: "HEAPU", Float: "HEAPF" })[kind]), type]);
const target = new URL("host/emscripten-gl.js", import.meta.url);
writeFileSync(target, `// SPDX-License-Identifier: MIT
// Copyright 2010 The Emscripten Authors
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in
// all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
// THE SOFTWARE.
//
// Generated from Emscripten ${version} by update-gl.mjs. Do not edit.

/** \`_malloc\` allocates in the heap that use() chose last. */
export default function emscripten_gl(_malloc, get_extensions) {
const Module = {}, err = console.error.bind(console);
const abort = (what) => { throw new Error(what); };
let ${views.map(([name]) => name).join(", ")};
const use = (buffer) => {
${views.map(([name, type]) => `  ${name} = new ${type}Array(buffer);`).join("\n")}
};

${[...items].filter((item) => kept.has(item) && !item.names.some((name) => /^HEAP/.test(name))).map(({ code }) => code).join("\n\n")}

return {
  use,
  ${helpers.join(",\n  ")},
  ${functions.map((name) => `${name}: _${name}`).join(",\n  ")},
};
}
`);
console.log(`Emscripten ${version}: ${functions.length} functions`);
