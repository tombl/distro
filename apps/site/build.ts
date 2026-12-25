// SPDX-License-Identifier: MIT

// Builds low.land: `node apps/site/build.ts deploy` makes deploy/site, the
// website with its root filesystem, and deploy/apk, the repository that it
// installs packages from. `scripts/publish-apk-repo.sh` signs the repository.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { type Artifact, file, merge, tree } from "../../packages/lowland/src/build/index.ts";
import { type ImageDirectory, writeImage } from "../../packages/lowland/src/erofs.ts";
import * as recipes from "../../packages/lowland/src/pkgs/index.ts";
import { pkg, repository, system } from "../../packages/lowland/src/pkgs/lib/index.ts";
import { build_packages } from "../../scripts/packages.ts";

/** The hosting provider rejects larger files. */
const MAX_FILE = 25_000_000;

const [out] = process.argv.slice(2);
if (out === undefined) throw new Error("usage: node apps/site/build.ts <directory>");

const beside = (path: string, mode?: number) => file(new URL(path, import.meta.url), { mode });

/** The files in a directory on this computer. */
function directory(path: string): Artifact {
  const files = readdirSync(path, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
  return tree(
    Object.fromEntries(
      files.map((name) => [`/${relative(path, name)}`, file(pathToFileURL(name))]),
    ),
  );
}

const run = (command: string, ...args: string[]) =>
  execFileSync(command, args, {
    cwd: import.meta.dirname,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  }).trim();

const files = run("nix", "build", "--no-link", "--print-out-paths", "../..#site");

// The site for systems that boot from their own disk, which `apk upgrade` updates.
const lowland_boot = pkg(() => ({
  name: "lowland-boot",
  // apk needs versions that increase.
  version: `0.${run("git", "log", "-1", "--format=%ct")}`,
  description: "Website, kernel and guest agent that start an installed system",
  license: "MIT AND GPL-2.0-only",
  dependencies: [recipes.busybox],
  files: tree({
    "/boot": directory(join(files, "installed")),
    // apk applies protection rules at directory granularity when deciding
    // whether a package file is locally modified. Protect the boot tree so a
    // deployment upgrade writes an administrator-edited file as .apk-new
    // instead of replacing the installed site's customization.
    "/etc/apk/protected_paths.d/lowland-boot.list": file("+boot/\n"),
  }),
}));

const root = merge(
  system([recipes.busybox, recipes.apkTools, recipes.e2fsprogs]),
  tree({
    "/init": beside("init.sh", 0o755),
    "/sbin/site-init": beside("init.sh", 0o755),
    "/sbin/install-lowland": beside("install-system.sh", 0o755),
    "/etc/apk/keys/site.rsa.pub": beside("keys/site.rsa.pub"),
    "/etc/os-release": file(`NAME="Lowland"
ID=lowland
PRETTY_NAME="Lowland"
HOME_URL="https://low.land/"
BUG_REPORT_URL="https://github.com/tombl/distro/issues"
`),
    "/etc/apk/repositories": file("http://assets.low.land/apk/wasm32/Packages.adb\n"),
    "/etc/resolv.conf": file("nameserver 192.0.2.1\n"),
  }),
);

// These two only build other packages.
const { perl: _perl, pkgconf: _pkgconf, ...published } = recipes;
const packages = [...Object.values(published), lowland_boot].map((recipe) => recipe());

const built = (await build_packages(
  tree({
    "/root": root,
    "/apk": repository(packages),
    "/site": directory(join(files, "live")),
  }),
  (event) => {
    if (event.type === "done" && !event.cached) console.log(`built ${event.label}`);
  },
)) as ImageDirectory;

/** Writes a directory's files to this computer. */
async function write(from: ImageDirectory, to: string) {
  await mkdir(to, { recursive: true });
  for (const [name, node] of from.entries) {
    if (node.type === "directory") await write(node, join(to, name));
    else if (node.type === "file") await writeFile(join(to, name), node.data.stream());
  }
}

await rm(out, { recursive: true, force: true });
const site = join(out, "site");
await write(built.entries.get("site") as ImageDirectory, site);
await write(built.entries.get("apk") as ImageDirectory, join(out, "apk"));
// The image never changes under its name, which has its digest. The browser
// reads parts of it as the machine needs them.
const image = await writeImage(built.entries.get("root") as ImageDirectory, {
  label: "LOWLAND_ROOT",
}).bytes();
if (image.length > MAX_FILE)
  throw new Error(`the root filesystem is ${image.length} bytes; the limit is ${MAX_FILE}`);
const sha = createHash("sha256").update(image).digest("hex");
await writeFile(join(site, `rootfs-${sha}.erofs`), image);
await writeFile(join(site, "rootfs.erofs.json"), JSON.stringify({ sha, size: image.length }));
