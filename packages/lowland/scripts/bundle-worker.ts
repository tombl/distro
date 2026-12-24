// SPDX-License-Identifier: MIT

// Bundles the machine's CPU worker, which tsc emitted to dist/machine/worker.js,
// into that one file. Every worker the machine starts loads its script as a
// new module graph: the HTTP cache spares the network, but no engine reuses
// another worker's parsed or linked modules, so each worker would fetch,
// compile and link each of the worker's modules again.
//
// spawn.ts starts workers from new URL("./worker.js", import.meta.url), so
// the bundle keeps that name, next to spawn.js. The worker only reaches
// Node's builtins through process.getBuiltinModule, so the bundle is the same
// for Node and browsers. The declarations keep describing the unbundled
// modules.

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const directory = new URL("../dist/machine/", import.meta.url);
const worker = fileURLToPath(new URL("worker.js", directory));

const result = await build({
  entryPoints: [worker],
  outfile: worker,
  allowOverwrite: true,
  bundle: true,
  format: "esm",
  platform: "neutral",
  target: "es2024",
  metafile: true,
  logLevel: "warning",
});

const outputs = Object.values(result.metafile.outputs);
const imports = outputs.flatMap((output) => output.imports.map((entry) => entry.path));
if (outputs.length !== 1 || imports.length > 0) {
  throw new Error(
    `the worker bundle must be one module with no imports; got ${outputs.length} outputs importing ${imports.join(", ") || "nothing"}`,
  );
}

// spawn.js starts every worker from this file, and the bundle must not name
// any file itself: Vite, for one, would emit the worker again from a
// new Worker(new URL("./worker.js", import.meta.url)) inside it.
const spawn = await readFile(new URL("spawn.js", directory), "utf8");
const urls = [...spawn.matchAll(/new URL\(("[^"]*"), import\.meta\.url\)/g)].map((m) => m[1]);
if (urls.length === 0 || urls.some((url) => url !== '"./worker.js"')) {
  throw new Error(
    `spawn.js must start workers from ./worker.js; found ${urls.join(", ") || "none"}`,
  );
}
if ((await readFile(worker, "utf8")).includes("import.meta.url")) {
  throw new Error("the worker bundle must not resolve URLs against its own");
}
