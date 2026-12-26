// SPDX-License-Identifier: MIT
// Lays out the site's files, without a bundler:
//
//   dist             the live site, which image.ts adds the system image to
//   build/installed  what an installed system serves itself
//
// Everything that index.html imports is in a directory named after its
// contents, so that it can be cached for good.
import { createHash } from "node:crypto";
import { cpSync, globSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

process.chdir(dirname(import.meta.dirname));

const assets = "build/assets";
for (const path of [assets, "build/installed", "dist"])
  rmSync(path, { recursive: true, force: true });
// The library finds the kernel and the agent beside its own directory.
const library = "../../packages/lowland";
const modules = globSync("dist/{*.js,!(build|cli|erofs|node|pkgs)/**/*.js}", { cwd: library });
for (const path of [...modules, "vmlinux.wasm", "agent.cpio"])
  cpSync(`${library}/${path}`, `${assets}/${path}`);
cpSync("../bridge-site/client.js", `${assets}/bridge-client.js`);
// An import map doesn't reach into a worker.
writeFileSync(
  `${assets}/opfs-disk-worker.js`,
  readFileSync("opfs-disk-worker.js", "utf8").replaceAll('from "lowland/', 'from "./dist/'),
);

const hash = createHash("sha256");
for (const path of globSync("**/*.*", { cwd: assets }).sort()) {
  const bytes = readFileSync(`${assets}/${path}`);
  hash.update(`${path}\0${bytes.length}\0`).update(bytes);
}
const directory = hash.digest("hex").slice(0, 32);

const index = readFileSync("index.html", "utf8").replaceAll("__ASSET_DIRECTORY__", directory);
for (const [out, mode] of [
  ["dist", "live"],
  ["build/installed", "installed"],
] as const) {
  mkdirSync(`${out}/static`, { recursive: true });
  cpSync(assets, `${out}/static/${directory}`, { recursive: true });
  cpSync("vendor", `${out}/vendor`, { recursive: true });
  writeFileSync(`${out}/index.html`, index.replaceAll("__BOOT_MODE__", mode));
}
for (const name of ["service-worker.js", "_headers"]) cpSync(name, `dist/${name}`);
