#!/usr/bin/env node

// The published npm packages. A workspace package is published iff its
// package.json is not `"private": true`; everything that packs, versions,
// validates, publishes or claims packages derives its list from here.
//
//   node scripts/packages.ts              published packages, in publish order
//   node scripts/packages.ts --versioned  manifests that carry the release version
//
// Both print JSON arrays of { name, directory, tarball? }, with directories
// relative to the workspace root.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

// Workspace package.json fields read by the release and packing commands.
// Private packages may have no version. Check it before using it in a range.
export interface Manifest {
  name: string;
  version?: unknown;
  private?: boolean;
  repository?: { directory?: string };
  engines?: { node?: string };
  bundledDependencies?: string[];
  bundleDependencies?: string[];
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  [field: string]: unknown;
}

export interface WorkspacePackage {
  directory: string;
  manifest: Manifest;
}

export interface PublishedPackage {
  name: string;
  directory: string;
  tarball: string;
}

function fail(message: string): never {
  console.error(`packages: ${message}`);
  process.exit(1);
}

export function workspaceRoot(start = process.cwd()) {
  let root = resolve(start);
  while (!existsSync(join(root, "pnpm-workspace.yaml"))) {
    const parent = dirname(root);
    if (parent === root) fail("could not find pnpm-workspace.yaml");
    root = parent;
  }
  return root;
}

export function readManifest(directory: string): Manifest {
  return JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
}

// Every named workspace package, by name, with its absolute directory.
export function workspacePackages(root: string) {
  const workspace = readFileSync(join(root, "pnpm-workspace.yaml"), "utf8");
  const directories = workspace.matchAll(/^\s*-\s+([^#\s]+)\s*$/gm);
  const packages = new Map<string, WorkspacePackage>();

  for (const [, directory] of directories) {
    if (!directory) continue;
    const absolute = resolve(root, directory);
    const manifest = readManifest(absolute);
    if (manifest.name) packages.set(manifest.name, { directory: absolute, manifest });
  }
  return packages;
}

function workspacePackage(packages: Map<string, WorkspacePackage>, name: string) {
  const pkg = packages.get(name);
  if (!pkg) fail(`missing workspace package ${name}`);
  return pkg;
}

// The archive name for a package in .#npm-packages: @scope/name → scope-name.tgz.
export function tarballName(name: string) {
  return `${name.replace(/^@/, "").replace("/", "-")}.tgz`;
}

function bundled(manifest: Manifest) {
  return manifest.bundledDependencies ?? manifest.bundleDependencies ?? [];
}

function workspaceDependencies(manifest: Manifest, packages: Map<string, WorkspacePackage>) {
  const names = new Set<string>();
  for (const field of ["dependencies", "optionalDependencies", "peerDependencies"]) {
    for (const name of Object.keys(manifest[field] ?? {})) if (packages.has(name)) names.add(name);
  }
  return names;
}

// Published packages, each after the published packages it depends on, so a
// release never exposes a version whose dependencies are not on npm yet.
export function publishedPackages(root: string, packages = workspacePackages(root)) {
  const published = [...packages.values()].filter(({ manifest }) => manifest.private !== true);
  const ordered: PublishedPackage[] = [];
  const visiting = new Set<string>();

  function visit({ directory, manifest }: WorkspacePackage) {
    if (ordered.some((pkg) => pkg.name === manifest.name)) return;
    if (visiting.has(manifest.name)) fail(`${manifest.name} is part of a dependency cycle`);
    visiting.add(manifest.name);
    for (const name of workspaceDependencies(manifest, packages)) {
      const dependency = workspacePackage(packages, name);
      if (dependency.manifest.private === true) {
        if (!bundled(manifest).includes(name)) {
          fail(`${manifest.name} depends on private ${name} without bundling it`);
        }
        continue;
      }
      visit(dependency);
    }
    visiting.delete(manifest.name);
    ordered.push({
      name: manifest.name,
      directory: relative(root, directory),
      tarball: tarballName(manifest.name),
    });
  }

  for (const pkg of published) {
    if (typeof pkg.manifest.version !== "string" || !pkg.manifest.version) {
      fail(`published ${pkg.manifest.name} has no string version`);
    }
    for (const field of ["description", "license", "homepage", "files"]) {
      if (!pkg.manifest[field]) fail(`published ${pkg.manifest.name} has no ${field}`);
    }
    if (pkg.manifest.repository?.directory !== relative(root, pkg.directory)) {
      fail(`published ${pkg.manifest.name} has a wrong repository.directory`);
    }
    if (!pkg.manifest.engines?.node) fail(`published ${pkg.manifest.name} has no engines.node`);
    visit(pkg);
  }
  return ordered;
}

// The manifests a release versions: the published packages and the private
// packages they bundle, whose manifests ship inside the published archives.
// Every other workspace package is private and must not carry a version, so
// there is nothing for a release to bump or a check to miss.
export function versionedPackages(root: string, packages = workspacePackages(root)) {
  const names = new Set<string>();
  for (const { name } of publishedPackages(root, packages)) {
    names.add(name);
    const pkg = workspacePackage(packages, name);
    for (const dependency of bundled(pkg.manifest)) names.add(dependency);
  }
  for (const [name, { manifest }] of packages) {
    if (!names.has(name) && manifest.version !== undefined) {
      fail(`${name} is neither published nor bundled, so it must not have a version`);
    }
  }
  return [...names].map((name) => {
    const pkg = workspacePackage(packages, name);
    return { name, directory: relative(root, pkg.directory) };
  });
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== "--versioned")) {
    fail("usage: packages.ts [--versioned]");
  }
  const root = workspaceRoot();
  const list = args[0] === "--versioned" ? versionedPackages(root) : publishedPackages(root);
  process.stdout.write(`${JSON.stringify(list, null, 2)}\n`);
}
