// SPDX-License-Identifier: MIT

// Recipes read their patches, sources and Python modules from beside
// themselves, with new URL("./patches/fix.patch", import.meta.url). tsc only
// emits modules and JSON, so copy the rest next to the recipes it emitted.

import { cp, glob } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const src = fileURLToPath(new URL("../src/pkgs/", import.meta.url));
const dist = fileURLToPath(new URL("../dist/pkgs/", import.meta.url));
for await (const file of glob(["*/patches/*.patch", "*/src/**/*.*", "*/*.{c,h,py}"], {
  cwd: src,
})) {
  await cp(`${src}${file}`, `${dist}${file}`);
}
