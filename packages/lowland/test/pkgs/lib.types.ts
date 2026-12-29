// SPDX-License-Identifier: MIT

// Compile-time checks for the package library's types. Nothing here runs.

import * as b from "../../src/build/value.ts";
import { type Package, pkg, source } from "../../src/pkgs/lib/index.ts";

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
function expect<T extends true>(): T | void {}

declare const src: b.Artifact;
const base = { version: "1", src, build: "make" };

const pkgs = { zlib: pkg(() => ({ name: "zlib", ...base, outputs: { dev: true } })) };
const plain = pkg(() => ({ name: "plain", ...base }));

// Overrides are inferred from destructured defaults.
const sqlite3 = pkg(({ zlib = pkgs.zlib(), cflags = "-O2" }) => ({
  name: "sqlite3",
  ...base,
  env: { CFLAGS: cflags },
  buildDeps: [zlib.dev],
  runtimeDeps: [zlib],
  outputs: { dev: { runtimeDeps: [zlib.dev] }, doc: true },
}));
expect<
  Equal<
    Parameters<typeof sqlite3>[0],
    Partial<{ zlib: ReturnType<typeof pkgs.zlib>; cflags: string }> | undefined
  >
>();
sqlite3({ cflags: "-Os" });
sqlite3({ zlib: pkgs.zlib({}) });
// @ts-expect-error cflags is a string.
sqlite3({ cflags: 1 });
// @ts-expect-error There is no such override.
sqlite3({ zz: pkgs.zlib() });
// @ts-expect-error A recipe without overrides takes none.
plain({ zlib: pkgs.zlib() });

// Each declared output is a Package on the package, and nothing else is.
expect<Equal<ReturnType<typeof pkgs.zlib>["dev"], Package>>();
expect<Equal<ReturnType<typeof plain>, Package>>();
const s: Package = sqlite3();
const dev: Package = sqlite3().dev;
const doc: Package = sqlite3().doc;
// @ts-expect-error sqlite3 has no lib output.
void sqlite3().lib;
// @ts-expect-error A package without outputs has no dev.
void plain().dev;
// @ts-expect-error Extra outputs have no outputs of their own.
void pkgs.zlib().dev.dev;
void [s, dev, doc];

// Outputs are true or options: never false, and never a reserved name.
// @ts-expect-error No false outputs.
pkg(() => ({ name: "x", ...base, outputs: { dev: false } }));
// @ts-expect-error No false outputs, even in a recipe with overrides.
pkg(({ name = "x" }) => ({ name, ...base, outputs: { dev: false } }));
// @ts-expect-error Nor anything else but true or options.
pkg(() => ({ name: "x", ...base, outputs: { dev: "yes" } }));
// @ts-expect-error Output dependencies are packages too.
pkg(() => ({ name: "x", ...base, outputs: { dev: { runtimeDeps: [src] } } }));
// @ts-expect-error $out is the main output.
pkg(() => ({ name: "x", ...base, outputs: { out: true } }));
// @ts-expect-error A package already has a name.
pkg(() => ({ name: "x", ...base, outputs: { name: true } }));
// @ts-expect-error A package already has runtimeDeps.
pkg(() => ({ name: "x", ...base, outputs: { runtimeDeps: true } }));
// @ts-expect-error Dependencies are packages, not arbitrary artifacts.
pkg(() => ({ name: "x", ...base, buildDeps: [src] }));
// Misspelt options get no excess-property error, as the result is inferred
// before it is checked; the recipe throws when it runs.
pkg(() => ({ name: "x", ...base, runtime_dep: [] }));
// @ts-expect-error A package needs a build script.
pkg(() => ({ name: "x", version: "1", src }));

// A package is an artifact wherever one goes.
b.union(sqlite3(), sqlite3().dev);

// Pins carry update metadata the build ignores.
source({
  url: "https://example.org/a.tar.gz",
  integrity: "sha256-…",
  version: "1",
  update: { github: "a/b" },
});
source(
  { url: "https://example.org/a.tar.gz", integrity: "sha256-…" },
  { patches: [src], root: src },
);
// @ts-expect-error Patches are artifacts.
source({ url: "https://example.org/a.tar.gz", integrity: "sha256-…" }, { patches: ["fix.patch"] });

const config = pkg(({ output = src }) => ({ name: "config", version: "1", output }));
const group = pkg(() => ({ name: "group", version: "1", runtimeDeps: [config()] }));
b.union(group(), config({ output: src }));
// @ts-expect-error A recipe installs files or supplies an output tree.
pkg(() => ({ ...base, name: "both", output: src }));
// @ts-expect-error A cache needs to specify which tool and directory to use.
pkg(() => ({ ...base, name: "x", cache: true }));
// @ts-expect-error A group has no environment.
pkg(() => ({ name: "group", version: "1", env: {} }));
