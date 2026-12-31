#!/usr/bin/env node

import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const bump = process.argv[2];
if (!["major", "minor", "patch"].includes(bump)) {
  console.error("usage: pnpm release <major|minor|patch>");
  process.exit(1);
}

function run(command, args, options = {}) {
  console.log(`$ ${command} ${args.join(" ")}`);
  return execFileSync(command, args, { encoding: "utf8", stdio: "inherit", ...options });
}

function output(command, args) {
  return execFileSync(command, args, { encoding: "utf8" }).trim();
}

function fail(message) {
  console.error(`release: ${message}`);
  process.exit(1);
}

function next_version(version, kind) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!match) fail(`unsupported version ${JSON.stringify(version)}`);
  let [, major, minor, patch] = match.map(Number);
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

const workspace = readFileSync("pnpm-workspace.yaml", "utf8");
const package_directories = [...workspace.matchAll(/^\s*-\s+([^#\s]+)\s*$/gm)].map((match) => match[1]);
const packages = package_directories
  .map((directory) => {
    const path = resolve(directory, "package.json");
    return { path, manifest: JSON.parse(readFileSync(path, "utf8")) };
  })
  .filter(({ manifest }) => typeof manifest.version === "string");

const versions = new Set(packages.map(({ manifest }) => manifest.version));
if (versions.size !== 1) fail(`workspace packages are not in lockstep: ${[...versions].join(", ")}`);
const version = next_version([...versions][0], bump);
const tag = `v${version}`;

if (spawnSync("git", ["show-ref", "--verify", "--quiet", `refs/tags/${tag}`]).status === 0) {
  fail(`tag ${tag} already exists`);
}

const changelog_path = resolve("CHANGELOG.md");
const changelog = readFileSync(changelog_path, "utf8");
const heading = "## [Unreleased]";
const heading_index = changelog.indexOf(heading);
if (heading_index === -1) fail("CHANGELOG.md has no [Unreleased] heading");
if (changelog.indexOf(heading, heading_index + heading.length) !== -1) {
  fail("CHANGELOG.md has more than one [Unreleased] heading");
}
const section_start = heading_index + heading.length;
const next_heading = changelog.slice(section_start).search(/^## \[/m);
const section_end = next_heading === -1 ? changelog.length : section_start + next_heading;
if (!changelog.slice(section_start, section_end).trim()) fail("CHANGELOG.md [Unreleased] section is empty");

for (const pkg of packages) {
  pkg.manifest.version = version;
  writeFileSync(pkg.path, `${JSON.stringify(pkg.manifest, null, 2)}\n`);
}

const date = new Date().toISOString().slice(0, 10);
writeFileSync(changelog_path, changelog.replace(heading, `${heading}\n\n## [${version}] - ${date}`));

const changed_files = ["CHANGELOG.md", ...packages.map(({ path }) => path)];
run("git", ["add", "--", ...changed_files]);
run("git", ["diff", "--cached", "--check"]);
run("git", ["commit", "-m", `Release ${tag}`]);
run("git", ["tag", "--annotate", tag, "--message", `Release ${tag}`]);

try {
  run("git", ["push", "--atomic", "origin", "HEAD:refs/heads/main", `refs/tags/${tag}`]);
} catch {
  fail(`push failed; the local release commit and ${tag} were kept for recovery`);
}

console.log(`Released ${tag}`);
