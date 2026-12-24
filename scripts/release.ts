#!/usr/bin/env node

import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { readManifest, versionedPackages, workspaceRoot } from "./packages.ts";

const bump = process.argv[2];
if (bump !== "major" && bump !== "minor" && bump !== "patch") {
  console.error("usage: pnpm release <major|minor|patch>");
  process.exit(1);
}

function run(command: string, args: string[]) {
  console.log(`$ ${command} ${args.join(" ")}`);
  return execFileSync(command, args, { encoding: "utf8", stdio: "inherit" });
}

function output(command: string, args: string[]) {
  return execFileSync(command, args, { encoding: "utf8" }).trim();
}

function fail(message: string): never {
  console.error(`release: ${message}`);
  process.exit(1);
}

function nextVersion(version: unknown, kind: "major" | "minor" | "patch") {
  const match = typeof version === "string" && /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!match) fail(`unsupported version ${JSON.stringify(version)}`);
  let major = Number(match[1]);
  let minor = Number(match[2]);
  let patch = Number(match[3]);
  if (kind === "major") [major, minor, patch] = [major + 1, 0, 0];
  if (kind === "minor") [minor, patch] = [minor + 1, 0];
  if (kind === "patch") patch += 1;
  return `${major}.${minor}.${patch}`;
}

if (output("git", ["status", "--porcelain"])) fail("worktree is not clean");
if (output("git", ["branch", "--show-current"]) !== "main") fail("releases must be made from main");

run("git", ["fetch", "origin", "main", "--tags"]);
if (output("git", ["rev-parse", "HEAD"]) !== output("git", ["rev-parse", "origin/main"])) {
  fail("main is not synchronized with origin/main");
}

// The published packages and the private packages they bundle carry the
// release version; the release job validates the same set.
const root = workspaceRoot();
const packages = versionedPackages(root).map(({ directory }) => {
  const dir = resolve(root, directory);
  return { path: resolve(dir, "package.json"), manifest: readManifest(dir) };
});

const versions = new Set(packages.map(({ manifest }) => manifest.version));
if (versions.size !== 1)
  fail(`workspace packages are not in lockstep: ${[...versions].join(", ")}`);
const version = nextVersion([...versions][0], bump);
const tag = `v${version}`;

if (spawnSync("git", ["show-ref", "--verify", "--quiet", `refs/tags/${tag}`]).status === 0) {
  fail(`tag ${tag} already exists`);
}

const changelogPath = resolve("CHANGELOG.md");
const changelog = readFileSync(changelogPath, "utf8");
const heading = "## [Unreleased]";
const headingIndex = changelog.indexOf(heading);
if (headingIndex === -1) fail("CHANGELOG.md has no [Unreleased] heading");
if (changelog.indexOf(heading, headingIndex + heading.length) !== -1) {
  fail("CHANGELOG.md has more than one [Unreleased] heading");
}
const sectionStart = headingIndex + heading.length;
const nextHeading = changelog.slice(sectionStart).search(/^## \[/m);
const sectionEnd = nextHeading === -1 ? changelog.length : sectionStart + nextHeading;
if (!changelog.slice(sectionStart, sectionEnd).trim())
  fail("CHANGELOG.md [Unreleased] section is empty");

for (const pkg of packages) {
  pkg.manifest.version = version;
  writeFileSync(pkg.path, `${JSON.stringify(pkg.manifest, null, 2)}\n`);
}

const versionPath = resolve(root, "packages/lowland/src/version.ts");
const versionSource = readFileSync(versionPath, "utf8");
const versionLine = /^export const VERSION = ".*";$/m;
if (!versionLine.test(versionSource)) fail(`${versionPath} has no VERSION`);
writeFileSync(
  versionPath,
  versionSource.replace(versionLine, `export const VERSION = "${version}";`),
);

const date = new Date().toISOString().slice(0, 10);
writeFileSync(changelogPath, changelog.replace(heading, `${heading}\n\n## [${version}] - ${date}`));

const changedFiles = ["CHANGELOG.md", versionPath, ...packages.map(({ path }) => path)];
run("git", ["add", "--", ...changedFiles]);
run("git", ["diff", "--cached", "--check"]);
run("git", ["commit", "-m", `Release ${tag}`]);
run("git", ["tag", "--annotate", tag, "--message", `Release ${tag}`]);

try {
  run("git", ["push", "--atomic", "origin", "HEAD:refs/heads/main", `refs/tags/${tag}`]);
} catch {
  fail(`push failed; the local release commit and ${tag} were kept for recovery`);
}

console.log(`Released ${tag}`);
