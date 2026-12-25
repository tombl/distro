#!/usr/bin/env node
// SPDX-License-Identifier: MIT

// Writes the modules.json of a Go program's recipe: the hash of the archive
// of each module it uses. Run it after changing source.json:
//
//   node scripts/go-modules.ts NAME [--tags TAGS] [PACKAGE...]
//
// NAME is the recipe's directory, and the tags and packages are those it
// builds. It needs a network and any `go` new enough for the program.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { glob, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { Pin } from "../src/pkgs/lib/source.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { tags: { type: "string", default: "" } },
});
const [name, ...packages] = positionals;
if (!name) throw new Error("usage: go-modules.ts NAME [--tags TAGS] [PACKAGE...]");
const recipe = new URL(`../src/pkgs/${name}/`, import.meta.url);
const pin: Pin = JSON.parse(await readFile(new URL("source.json", recipe), "utf8"));

const sha256 = (bytes: Uint8Array) =>
  `sha256-${createHash("sha256").update(bytes).digest("base64")}`;

// The cache writes A as !a, for systems that ignore case.
const unescape = (name: string) =>
  name.replaceAll(/!([a-z])/g, (_, letter: string) => letter.toUpperCase());

const work = await mkdtemp(join(tmpdir(), "go-modules-"));
// Go makes its module cache read-only, so rm() alone can't empty it.
const env = {
  ...process.env,
  GOMODCACHE: join(work, "modules"),
  GOFLAGS: "-mod=readonly -modcacherw",
  GOTOOLCHAIN: "local",
  GOWORK: "off",
  // The nearest system that every Go knows. Its processor only picks files
  // inside the same modules.
  GOOS: "linux",
  GOARCH: "386",
  CGO_ENABLED: "0",
};
const go = (...args: string[]) =>
  execFileSync("go", args, { cwd: work, env, encoding: "utf8", maxBuffer: 2 ** 28 });
try {
  const response = await fetch(pin.url);
  if (!response.ok) throw new Error(`GET ${pin.url}: ${response.status}`);
  const source = Buffer.from(await response.arrayBuffer());
  if (sha256(source) !== pin.integrity)
    throw new Error(`${pin.url} has ${sha256(source)}, not ${pin.integrity}`);
  execFileSync("tar", ["-xz", "--strip-components=1"], { cwd: work, input: source });

  // Loading the packages downloads just the modules that go install looks in.
  go("list", "-deps", `-tags=${values.tags}`, ...(packages.length ? packages : ["."]));
  const cache = join(work, "modules/cache/download");
  const modules: Record<string, string> = {};
  const archives = await Array.fromAsync(glob("**/@v/*.zip", { cwd: cache }));
  for (const archive of archives.sort()) {
    const [path, version] = archive.slice(0, -".zip".length).split("/@v/").map(unescape) as [
      string,
      string,
    ];
    modules[`${path}@${version}`] = sha256(await readFile(join(cache, archive)));
  }
  await writeFile(new URL("modules.json", recipe), `${JSON.stringify(modules, null, 2)}\n`);
  console.log(`${name} uses ${archives.length} modules`);
} finally {
  await rm(work, { recursive: true, force: true });
}
