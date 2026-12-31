#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

function fail(message) {
  console.error(`pack-package: ${message}`);
  process.exit(1);
}

function read_manifest(directory) {
  return JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
}

function workspace_packages(root) {
  const workspace = readFileSync(join(root, "pnpm-workspace.yaml"), "utf8");
  const directories = [...workspace.matchAll(/^\s*-\s+([^#\s]+)\s*$/gm)].map((match) => match[1]);
  const packages = new Map();

  for (const directory of directories) {
    const absolute = resolve(root, directory);
    const manifest = read_manifest(absolute);
    if (manifest.name) packages.set(manifest.name, { directory: absolute, manifest });
  }
  return packages;
}

// The default catalog: the indented `name: range` lines under `catalog:`.
function workspace_catalog(root) {
  const workspace = readFileSync(join(root, "pnpm-workspace.yaml"), "utf8");
  const block = workspace.match(/^catalog:\n((?:[ \t]+.*\n?)*)/m)?.[1] ?? "";
  const catalog = new Map();
  for (const line of block.split("\n")) {
    const entry = line.match(/^\s+("[^"]+"|'[^']+'|[^:\s]+):\s*(.+?)\s*$/);
    if (entry) catalog.set(entry[1].replace(/^["']|["']$/g, ""), entry[2].replace(/^["']|["']$/g, ""));
  }
  return catalog;
}

function published_range(specifier, version) {
  const range = specifier.slice("workspace:".length);
  if (range === "" || range === "*") return version;
  if (range === "^") return `^${version}`;
  if (range === "~") return `~${version}`;
  if (/^[~^]/.test(range)) return range;
  if (/^\d/.test(range)) return range;
  fail(`unsupported workspace range ${JSON.stringify(specifier)}`);
}

function publish_manifest(manifest, packages, catalog) {
  const published = structuredClone(manifest);
  for (const field of ["dependencies", "optionalDependencies", "peerDependencies", "devDependencies"]) {
    for (const [name, specifier] of Object.entries(published[field] ?? {})) {
      if (specifier === "catalog:" || specifier === "catalog:default") {
        if (!catalog.has(name)) fail(`${manifest.name} references ${name} missing from the catalog`);
        published[field][name] = catalog.get(name);
        continue;
      }
      if (typeof specifier !== "string" || !specifier.startsWith("workspace:")) continue;
      const dependency = packages.get(name);
      if (!dependency) fail(`${manifest.name} references missing workspace package ${name}`);
      published[field][name] = published_range(specifier, dependency.manifest.version);
    }
  }
  if (/"(?:workspace|catalog):/.test(JSON.stringify(published))) {
    fail(`${manifest.name} has an unsupported workspace or catalog reference`);
  }
  return published;
}

function pack_files(directory) {
  const output = execFileSync(
    "npm",
    ["pack", "--dry-run", "--json", "--ignore-scripts", directory],
    { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
  );
  const result = JSON.parse(output);
  if (result.length !== 1) fail(`expected one package from ${directory}`);
  return result[0].files.map(({ path }) => path);
}

function copy_package_files(source, destination) {
  for (const path of pack_files(source)) {
    if (path === "package.json") continue;
    const input = resolve(source, path);
    const output = resolve(destination, path);
    if (relative(source, input).startsWith(`..${sep}`)) fail(`package file escapes source: ${path}`);
    mkdirSync(dirname(output), { recursive: true });
    cpSync(input, output, { recursive: true, dereference: true });
  }
}

const args = process.argv.slice(2);
const out_index = args.indexOf("--out");
const package_argument = args[0];
if (!package_argument || (out_index !== -1 && !args[out_index + 1])) {
  fail("usage: pack-package.mjs PACKAGE_DIRECTORY [--out ARCHIVE]");
}

let root = resolve(process.cwd());
while (!existsSync(join(root, "pnpm-workspace.yaml"))) {
  const parent = dirname(root);
  if (parent === root) fail("could not find pnpm-workspace.yaml");
  root = parent;
}

const package_directory = resolve(process.cwd(), package_argument);
const packages = workspace_packages(root);
const catalog = workspace_catalog(root);
const manifest = read_manifest(package_directory);
const workspace_package = packages.get(manifest.name);
if (!workspace_package || workspace_package.directory !== package_directory) {
  fail(`${package_directory} is not a package in this workspace`);
}

const temporary = mkdtempSync(join(tmpdir(), "lowland-pack-"));
try {
  const stage = join(temporary, "package");
  mkdirSync(stage);
  copy_package_files(package_directory, stage);
  writeFileSync(join(stage, "package.json"), `${JSON.stringify(publish_manifest(manifest, packages, catalog), null, 2)}\n`);

  for (const name of manifest.bundledDependencies ?? manifest.bundleDependencies ?? []) {
    const dependency = packages.get(name);
    if (!dependency) fail(`${manifest.name} bundles missing workspace package ${name}`);
    const destination = join(stage, "node_modules", ...name.split("/"));
    mkdirSync(destination, { recursive: true });
    copy_package_files(dependency.directory, destination);
    writeFileSync(
      join(destination, "package.json"),
      `${JSON.stringify(publish_manifest(dependency.manifest, packages, catalog), null, 2)}\n`,
    );
  }

  const packed = JSON.parse(
    execFileSync(
      "npm",
      ["pack", "--json", "--ignore-scripts", "--pack-destination", temporary, stage],
      { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
    ),
  );
  if (packed.length !== 1) fail(`expected one packed archive for ${manifest.name}`);
  const source_archive = join(temporary, packed[0].filename);
  const output_argument = out_index === -1 ? packed[0].filename : args[out_index + 1];
  const output_archive = isAbsolute(output_argument)
    ? output_argument
    : resolve(process.cwd(), output_argument);
  mkdirSync(dirname(output_archive), { recursive: true });
  rmSync(output_archive, { force: true });
  copyFileSync(source_archive, output_archive);
  console.log(`${manifest.name}: ${output_archive}`);
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
