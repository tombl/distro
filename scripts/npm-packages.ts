#!/usr/bin/env node

// Packs every published package into npm-packages/, for publish.ts. Run it
// through `pnpm npm-packages`, which builds what the archives contain first.

import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { publishedPackages, workspaceRoot } from "./packages.ts";

const root = workspaceRoot();
const output = join(root, "npm-packages");
rmSync(output, { recursive: true, force: true });
for (const { directory, tarball } of publishedPackages(root)) {
  const pack = join(import.meta.dirname, "pack-package.ts");
  const args = [pack, directory, "--out", join(output, tarball)];
  execFileSync(process.execPath, args, { cwd: root, stdio: "inherit" });
}
