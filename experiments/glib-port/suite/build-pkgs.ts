// Builds recipes one at a time: build-pkgs.ts NAME... (NAME or NAME.output), and times each.
import * as pkgs from "/home/user/workspace/glib/packages/lowland/src/pkgs/index.ts";
import { build } from "/home/user/workspace/glib/packages/lowland/src/build/index.ts";
import { diskScratch } from "/home/user/workspace/glib/packages/lowland/src/node/index.ts";
import { workStore } from "/home/user/workspace/glib/packages/lowland/ci/store.ts";
const store = workStore(), scratch = diskScratch();
for (const arg of process.argv.slice(2)) {
  const [name, output] = arg.split(".");
  const start = Date.now();
  let pkg = (pkgs as any)[name]();
  if (output) pkg = pkg[output];
  try {
    await build(pkg, { store, scratch, jobs: 1, onProgress(e: any) { if (e.type === "start") console.log(`${new Date().toISOString().slice(11, 19)} ${e.label}`); else if (process.env.V && e.type === "log") process.stdout.write(e.chunk); } } as any);
    console.log(`BUILT ${arg} ${((Date.now() - start) / 1000).toFixed(0)}s`);
  } catch (e: any) { console.log(`FAILED ${arg}: ${String(e?.message ?? e).slice(-3000)}`); }
}
process.exit(0);
