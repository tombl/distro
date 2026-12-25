// deps.ts OUT: writes the libraries Ruby links, zlib and OpenSSL, from this checkout's recipes.
import { rm } from "node:fs/promises";
import { workStore } from "../../packages/lowland/ci/store.ts";
import { build, union } from "../../packages/lowland/src/build/index.ts";
import { extract } from "../../packages/lowland/src/cli/extract.ts";
import { diskScratch } from "../../packages/lowland/src/node/index.ts";
import * as pkgs from "../../packages/lowland/src/pkgs/index.ts";

process.umask(0o022);
const out = process.argv[2]!;
const deps = union(pkgs.zlib() as any, (pkgs.openssl() as any).dev);
const result = await build(deps, {
  store: workStore(),
  scratch: diskScratch(),
  jobs: 1,
  whole: true,
} as any);
await rm(out, { recursive: true, force: true });
await extract(result, out);
