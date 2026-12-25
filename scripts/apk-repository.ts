// SPDX-License-Identifier: MIT
// Builds the package repository that low.land serves: every package in the
// collection, the workspace's, and the site that an installed system boots.
//
//   pnpm --filter=lowland build && pnpm --filter=@lowland/site build:files
//   pnpm --filter=@lowland/site build:windows
//   node scripts/apk-repository.ts DIRECTORY
//
// It is unsigned, and apk-sign.ts signs the index.
import { stat } from "node:fs/promises";
import * as site from "../apps/site/packages.ts";
import * as windows from "../apps/site/src/windows/packages.ts";
import * as pkgs from "../packages/lowland/src/pkgs/index.ts";
import { write } from "./build.ts";

const { lib } = pkgs;
type Recipe = () => pkgs.lib.Package;

/** Each package and its extra outputs, such as `bzip2-dev`, but not programs only its tests run. */
export function published(): pkgs.lib.Package[] {
  const { lib: _lib, Package: _type, ...collection } = pkgs as Record<string, unknown>;
  return [collection, windows, site]
    .flatMap((module) => Object.values(module) as Recipe[])
    .flatMap((recipe) => {
      const pkg = recipe();
      const outputs = Object.entries(pkg).filter(([name]) => name !== "tests");
      return [
        pkg,
        ...outputs.map(([, value]) => value).filter((value) => value instanceof lib.Package),
      ];
    });
}

if (import.meta.main) {
  const [directory, ...extra] = process.argv.slice(2);
  if (!directory || extra.length) throw new Error("usage: apk-repository.ts DIRECTORY");
  const packages = published();
  await write(lib.apk.repository(packages, { description: "Lowland packages" }), directory);
  const { size } = await stat(`${directory}/wasm32/Packages.adb`);
  console.log(`${packages.length} packages, with an index of ${size} bytes, in ${directory}`);
}
