// SPDX-License-Identifier: MIT
// Builds the package repository that low.land serves: every package in the
// collection, the workspace's, and the site that an installed system boots.
//
//   pnpm --filter=lowland build && pnpm --filter=@lowland/site build
//   node scripts/apk-repository.ts DIRECTORY
//
// It is unsigned, and apk-sign.ts signs the index. With --test, DIRECTORY gets
// the repository that the site's tests install from: signed with a key of its
// own, and with a newer lowland-workspace than the live system has.
import { stat } from "node:fs/promises";
import { parseArgs } from "node:util";
import * as site from "../apps/site/packages.ts";
import * as windows from "../apps/site/src/windows/packages.ts";
import * as pkgs from "../packages/lowland/src/pkgs/index.ts";
import { write } from "./build.ts";
import { write_test_repository } from "./test-repository.ts";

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
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { test: { type: "boolean" } },
  });
  const [directory, ...extra] = positionals;
  if (!directory || extra.length) throw new Error("usage: apk-repository.ts [--test] DIRECTORY");
  const repository = (packages: pkgs.lib.Package[]) =>
    lib.apk.repository(packages, { description: "Lowland packages" });
  const packages = published();
  if (values.test) {
    const newer = site.lowland_workspace({ revision: 1 });
    const upgraded = packages.map((pkg) => (pkg.name === newer.name ? newer : pkg));
    await write_test_repository(repository(upgraded), directory);
  } else {
    await write(repository(packages), directory);
    const { size } = await stat(`${directory}/wasm32/Packages.adb`);
    console.log(`${packages.length} packages, with an index of ${size} bytes, in ${directory}`);
  }
}
