// SPDX-License-Identifier: MIT

import { type BuildOptions, build } from "../../src/build/index.ts";
import { lib } from "../../src/pkgs/index.ts";

/**
 * Runs a project's own tests in a build machine, with the same tools and
 * settings as its recipe, and returns what `script` writes to `$out/log`. A
 * script that fails fails the test, and its output is in the error.
 */
export async function suite(
  pin: Parameters<typeof lib.source>[0] & { version: string },
  recipe: { name: string; build: string } & Partial<
    Pick<lib.PackageOptions, "src" | "buildDeps" | "env" | "maxMemory">
  >,
  options: BuildOptions,
): Promise<string> {
  const tested = lib.pkg(() => ({ version: pin.version, src: lib.source(pin), ...recipe }));
  const result = await build(tested(), options);
  return (await result.read("/log")).text();
}
