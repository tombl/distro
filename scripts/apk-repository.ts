// Builds the package repository that low.land serves: every package in the
// collection, the desktop's, and the site that an installed system boots.
//
//   pnpm --filter=lowland build && pnpm --filter=@lowland/site build
//   node scripts/apk-repository.ts DIRECTORY
//
// It is unsigned, and apk-sign.ts signs the index. With --test, DIRECTORY gets
// a copy signed with a key of its own, as test-repository.ts describes, where
// lowland-workspace is newer than in the system image.
import { stat } from "node:fs/promises";
import { parseArgs } from "node:util";
import * as pkgs from "lowland/pkgs";
import * as site from "../apps/site/packages.ts";
import * as windows from "../apps/site/src/windows/packages.ts";
import { write } from "./build.ts";
import { writeTestRepository } from "./test-repository.ts";

const { lib } = pkgs;
type Recipe = () => pkgs.lib.Package;

// In the collection, but not offered to installed systems yet.
const unpublished = new Set([
  ...[
    "bat",
    "bottom",
    "delta",
    "dust",
    "eza",
    "fd",
    "helix",
    "hyperfine",
    "jj",
    "just",
    "ripgrep",
    "sd",
    "starship",
    "tokei",
    "uutils",
    "zoxide",
  ],
]);

/** Each package and its extra outputs, such as `bzip2-dev`, but not programs only its tests run. */
export function published(): pkgs.lib.Package[] {
  const recipes: Recipe[] = [pkgs, windows, site].flatMap((module) =>
    Object.entries(module).flatMap(([name, value]) =>
      name === "lib" || name === "Package" ? [] : [value as Recipe],
    ),
  );
  return recipes.flatMap((recipe) => {
    const pkg = recipe();
    if (unpublished.has(pkg.name)) return [];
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
    await writeTestRepository(repository(upgraded), directory);
  } else {
    await write(repository(packages), directory);
    const { size } = await stat(`${directory}/wasm32/Packages.adb`);
    console.log(`${packages.length} packages, with an index of ${size} bytes, in ${directory}`);
  }
}
