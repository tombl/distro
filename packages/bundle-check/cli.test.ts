// SPDX-License-Identifier: MIT

// Runs the command line from the archive that `pnpm npm-packages` made for npm,
// installed in a project of its own, so that a file missing from it fails here.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const archive = join(import.meta.dirname, "../../npm-packages/lowland.tgz");

test("the packed command builds a recipe, makes an image and runs a machine", () => {
  using project = mkdtempDisposableSync(join(tmpdir(), "lowland-packed-"));
  const cwd = project.path;
  const installed = join(cwd, "node_modules/lowland");
  mkdirSync(installed, { recursive: true });
  execFileSync("tar", ["-xzf", archive, "--strip-components=1", "-C", installed]);
  const lowland = (...args: string[]) =>
    execFileSync(process.execPath, [join(installed, "dist/cli/cli.js"), ...args], {
      cwd,
      maxBuffer: 2 ** 24,
      timeout: 120_000,
    });

  writeFileSync(
    join(cwd, "recipe.ts"),
    `import { file } from "lowland/build";
const greeting: string = "hello";
export const motd = file(greeting);
`,
  );
  lowland("build", "./recipe.ts", "motd", "--offline", "--store", "./cache", "-o", "motd");
  assert.equal(readFileSync(join(cwd, "motd"), "utf8"), "hello");

  // An image of nothing but one program, taken from the image the package ships.
  writeFileSync(join(cwd, "busybox"), lowland("run", "cat", "/bin/busybox"));
  lowland(
    ...["image", "-f", "busybox:/bin/busybox:0755", "-l", "/bin/cat=busybox"],
    ...["-f", "motd:/etc/motd:0644", "-o", "image.erofs"],
  );
  const output = lowland("run", "--image", "image.erofs", "cat", "/etc/motd");
  assert.equal(output.toString(), "hello");
});
