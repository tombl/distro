// Writes a built recipe to a directory: extract.ts NAME[.output] DIR
import * as pkgs from "/home/user/workspace/glib/packages/lowland/src/pkgs/index.ts";
import { build } from "/home/user/workspace/glib/packages/lowland/src/build/index.ts";
import { extract } from "/home/user/workspace/glib/packages/lowland/src/cli/extract.ts";
import { workStore } from "/home/user/workspace/glib/packages/lowland/ci/store.ts";
const [n, dir] = process.argv.slice(2); const [a, b] = n!.split(".");
let p = (pkgs as any)[a!](); if (b) p = p[b];
await extract((await build(p.output, { store: workStore(), executor: { identity: undefined } as any && undefined } as any)) as any, dir!);
process.exit(0);
