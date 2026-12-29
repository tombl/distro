// SPDX-License-Identifier: MIT
// The package repository that low.land serves: every package in the
// collection, and the site that an installed system boots. It is unsigned,
// and sign.ts signs its index.
import * as pkgs from "lowland/pkgs";
import * as site from "./packages.ts";

const { lib } = pkgs;
type Recipe = () => pkgs.lib.Package;

/** Each package and its extra outputs, such as `bzip2-dev`, but not programs only its tests run. */
export function published(): pkgs.lib.Package[] {
  const { lib: _lib, Package: _type, ...collection } = pkgs as Record<string, unknown>;
  return [collection, site]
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

export default () => lib.apk.repository(published(), { description: "Lowland packages" });
