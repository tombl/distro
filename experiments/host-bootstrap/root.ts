// SPDX-License-Identifier: MIT
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { build, store_trees } from "../../packages/lowland/src/build/index.ts";
import { diskStore } from "../../packages/lowland/src/node/disk-store.ts";
import { alpine } from "./apk.ts";

const dir = process.argv[2]!;
const store = diskStore(join(dir, "store"));
const start = performance.now();
const result = await build(alpine, { store });
const trees = store_trees(store);
let size = 0,
  count = 0;
async function visit(hash: string) {
  for (const entry of await trees.read(hash)) {
    count++;
    if (entry.kind === "dir") await visit(entry.hash);
    if (entry.kind === "file") size += entry.size;
  }
}
await visit(result.hash!);
console.log({ hash: result.hash, size, count, ms: Math.round(performance.now() - start) });
await writeFile(join(dir, "alpine.hash"), result.hash!);
