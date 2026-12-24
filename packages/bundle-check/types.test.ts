// SPDX-License-Identifier: MIT

// Type-checks a program against the archive that `pnpm npm-packages` made for
// npm. skipLibCheck hides a declaration that refers to one left out of the
// package, and turns whatever has that type into `any`, so this leaves it off.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

const archive = join(import.meta.dirname, "../../npm-packages/lowland.tgz");
const { resolve } = createRequire(import.meta.url);

const PROGRAM = `
import { build, exec, memoryStore, tree } from "lowland/build";
import { bash, lib } from "lowland/pkgs";

export const result = build(exec({ root: bash(), argv: ["true"] }), { store: memoryStore() });
export const hello = lib.pkg(() => ({ name: "hello", version: "1", src: tree({}), build: "" }));
export const used = tree({ "/": hello() });

// @ts-expect-error: a package is not a number, unless its type was lost.
export const wrong: number = bash();
// @ts-expect-error
export const wrong_too: number = hello();

// Only TypeScript's web worker library has this, not the DOM one.
declare global {
  interface FileSystemSyncAccessHandle {}
}
`;

test("every entry point of the packed package has whole types", () => {
  using project = mkdtempDisposableSync(join(tmpdir(), "lowland-types-"));
  const modules = join(project.path, "node_modules");
  const installed = join(modules, "lowland");
  mkdirSync(installed, { recursive: true });
  const tar = spawnSync("tar", ["-xzf", archive, "--strip-components=1", "-C", installed]);
  assert.equal(tar.status, 0, String(tar.stderr));
  mkdirSync(join(modules, "@types"));
  const node_types = realpathSync(dirname(resolve("@types/node/package.json")));
  symlinkSync(node_types, join(modules, "@types/node"), "junction");

  const { exports } = JSON.parse(readFileSync(join(installed, "package.json"), "utf8"));
  const imports = Object.keys(exports).map((path) => `import "lowland${path.slice(1)}";\n`);
  assert.ok(imports.length > 1);
  writeFileSync(join(project.path, "index.ts"), imports.join("") + PROGRAM);
  const compilerOptions = {
    module: "nodenext",
    target: "es2024",
    lib: ["es2024", "esnext.disposable", "dom"],
    types: ["node"],
    strict: true,
    noEmit: true,
  };
  writeFileSync(
    join(project.path, "tsconfig.json"),
    JSON.stringify({ compilerOptions, files: ["index.ts"] }),
  );
  const tsc = join(dirname(resolve("typescript/package.json")), "bin/tsc");
  const { status, stdout, stderr } = spawnSync(process.execPath, [tsc, "-p", project.path], {
    encoding: "utf8",
  });
  assert.equal(status, 0, stdout + stderr);
});
