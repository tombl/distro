#!/usr/bin/env node

// Runs the VM test suites listed in test-suites.json with node:test. Nix only
// builds their inputs; the tests boot them with lowland and assert in JS.
//
//   node scripts/test-vm.ts [--fixtures <directory>] [suite ...] [-- node-test-args]
//       Runs the suites, all of them by default. With --fixtures, or with
//       $LOWLAND_TEST_ASSETS, reads assets from a directory and never runs Nix.
//       A manifest.json in the directory is checked first.
//   node scripts/test-vm.ts export <directory> [suite ...]
//       Builds the suites' assets with Nix and copies them into the directory
//       as regular files, with a manifest.json of their sizes and hashes.
//   node scripts/test-vm.ts list
//       Prints the suite names as a JSON array, for CI matrices.
//
// The tests import the built lowland package: run `pnpm artifacts` and
// `pnpm --filter=lowland build` first, or install the published files.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { chmod, cp, mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { suiteAssets, testSuite, testSuites } from "./test-assets.ts";

const repository = dirname(dirname(fileURLToPath(import.meta.url)));

/** What `export` writes beside the assets, and what a run checks. */
export interface FixtureManifest {
  suites: string[];
  assets: Record<string, { size: number; sha256: string }>;
}

async function sha256(path: string) {
  const hash = createHash("sha256");
  await pipeline(createReadStream(path), hash);
  return hash.digest("hex");
}

// Include relative names as well as bytes for an offline APK repository.
// An artifact download can change modes and timestamps.
async function fingerprint(path: string): Promise<{ size: number; sha256: string }> {
  const info = await stat(path);
  if (!info.isDirectory()) return { size: info.size, sha256: await sha256(path) };
  let size = 0;
  const hash = createHash("sha256");
  for (const name of (await readdir(path)).sort()) {
    const entry = await fingerprint(join(path, name));
    hash.update(JSON.stringify([name, entry]));
    size += entry.size;
  }
  return { size, sha256: hash.digest("hex") };
}

function selectSuites(names: string[]) {
  const all = Object.keys(testSuites());
  for (const name of names) testSuite(name);
  return names.length > 0 ? names : all;
}

async function exportFixtures(directory: string, suites: string[]) {
  const manifest: FixtureManifest = { suites, assets: {} };
  await mkdir(directory, { recursive: true });
  if ((await readdir(directory)).length)
    throw new Error(`export needs an empty directory: ${directory}`);
  delete process.env.LOWLAND_TEST_ASSETS;
  for (const suite of suites) {
    const source = await suiteAssets(suite);
    for (const name of testSuite(suite).assets) {
      if (name in manifest.assets) continue;
      const target = join(directory, name);
      await cp(join(source, name), target, {
        recursive: true,
        dereference: true,
        force: false,
        errorOnExist: true,
      });
      const info = await stat(target);
      // Store paths are read-only; the copies are ordinary files.
      if (info.isDirectory()) {
        await chmod(target, 0o755);
        for (const entry of await readdir(target, { recursive: true, withFileTypes: true })) {
          await chmod(join(entry.parentPath, entry.name), entry.isDirectory() ? 0o755 : 0o644);
        }
      } else await chmod(target, 0o644);
      manifest.assets[name] = await fingerprint(target);
      console.error(`exported ${name}`);
    }
  }
  await writeFile(join(directory, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
}

// A downloaded directory must hold what the suites read, unchanged.
async function verifyFixtures(directory: string, suites: string[]) {
  const manifestPath = join(directory, "manifest.json");
  const manifest: FixtureManifest | undefined = existsSync(manifestPath)
    ? JSON.parse(await readFile(manifestPath, "utf8"))
    : undefined;
  const problems: string[] = [];
  for (const suite of suites) {
    for (const name of testSuite(suite).assets) {
      const path = join(directory, name);
      if (!existsSync(path)) {
        problems.push(`${name} (suite ${suite}) is missing`);
        continue;
      }
      if (!manifest) continue;
      const expected = manifest.assets[name];
      const actual = await fingerprint(path);
      if (!expected || actual.size !== expected.size || actual.sha256 !== expected.sha256) {
        problems.push(`${name} does not match ${manifestPath}`);
      }
    }
  }
  if (problems.length > 0) {
    throw new Error(`fixtures in ${directory} are unusable:\n  ${problems.join("\n  ")}`);
  }
}

async function runSuites(suites: string[], fixtures: string | undefined, testArgs: string[]) {
  if (!existsSync(join(repository, "packages/lowland/dist/index.js"))) {
    throw new Error("lowland is not built: run `pnpm --filter=lowland build`");
  }
  let failed = false;
  for (const suite of suites) {
    console.error(`# suite ${suite}: ${testSuite(suite).description}`);
    // Without fixtures, build the suite's assets before its tests start, so a
    // failed build is reported as one rather than as failing tests.
    const env = { ...process.env, LOWLAND_TEST_ASSETS: fixtures ?? (await suiteAssets(suite)) };
    // Suites boot machines. Running two files at once only makes their guests
    // compete for the same CPUs.
    const child = spawnSync(
      process.execPath,
      ["--test", "--test-concurrency=1", ...testArgs, ...testSuite(suite).tests],
      { cwd: repository, env, stdio: "inherit" },
    );
    if (child.error) throw child.error;
    if (child.status !== 0) failed = true;
  }
  return failed ? 1 : 0;
}

const separator = process.argv.indexOf("--", 2);
const ownArgs = separator < 0 ? process.argv.slice(2) : process.argv.slice(2, separator);
const testArgs = separator < 0 ? [] : process.argv.slice(separator + 1);
const { values, positionals } = parseArgs({
  args: ownArgs,
  allowPositionals: true,
  options: { fixtures: { type: "string" } },
});

const [command, ...rest] = positionals;
try {
  if (command === "list") {
    console.log(JSON.stringify(Object.keys(testSuites())));
  } else if (command === "export") {
    const [directory, ...names] = rest;
    if (!directory) throw new Error("usage: test-vm.ts export <directory> [suite ...]");
    await exportFixtures(resolve(directory), selectSuites(names));
  } else {
    const suites = selectSuites(positionals);
    const fixtures = values.fixtures ? resolve(values.fixtures) : process.env.LOWLAND_TEST_ASSETS;
    if (fixtures) await verifyFixtures(fixtures, suites);
    process.exitCode = await runSuites(suites, fixtures, testArgs);
  }
} catch (error) {
  console.error(`test-vm: ${error instanceof Error ? error.message : error}`);
  process.exitCode = 2;
}
