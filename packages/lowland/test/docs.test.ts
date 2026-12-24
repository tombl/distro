// SPDX-License-Identifier: MIT

// Runs the code in the docs as a reader would, copied into a new project.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../src/cli/cli.ts", import.meta.url));
const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
const page = (path: string) => readFile(new URL(`../../../${path}`, import.meta.url), "utf8");

const scratch = await mkdtemp(join(tmpdir(), "lowland-docs-"));
after(() => rm(scratch, { recursive: true, force: true }));

/** The code blocks below a heading, up to the next heading. */
async function blocks(path: string, heading: string) {
  const section = (await page(path)).split(`\n## ${heading}\n`)[1]?.split("\n## ")[0];
  assert.ok(section, `${path} has no section "${heading}"`);
  return [...section.matchAll(/^```\w*\n(.*?)^```$/gms)].map(([, code]) => code!);
}

/** Points a snippet's `lowland` imports at this checkout. */
const link = (code: string) =>
  code.replace(/(?<=from ")lowland(\/[\w/]+)?(?=")/g, (specifier) => {
    const { default: built } = manifest.exports[specifier.replace("lowland", ".")];
    return new URL(`../${built.replace("dist", "src").replace(/js$/, "ts")}`, import.meta.url).href;
  });

function node(...args: string[]) {
  const { status, stdout, stderr } = spawnSync(process.execPath, args, {
    cwd: scratch,
    encoding: "utf8",
    timeout: 120_000,
  });
  assert.equal(status, 0, stderr);
  return stdout;
}

async function run_snippet(...code: string[]) {
  await writeFile(join(scratch, "snippet.mts"), link(code.join("\n")));
  return node("snippet.mts");
}

test("the package README's example can write to /tmp", async () => {
  const [example] = (await blocks("packages/lowland/README.md", "JavaScript")) as [string];
  const output = await run_snippet(example, `console.log(await guest.run(["touch", "/tmp/x"]));`);
  assert.match(output, /Linux.*code: 0/s);
});

test("the pages that say how to start name the Node.js versions", async () => {
  assert.equal(manifest.engines.node, "^24.20.0 || >=26.7.0");
  for (const path of ["README.md", "docs/recipes/start.md", "packages/lowland/README.md"]) {
    assert.match(await page(path), /Node\.js 24\.20 or later on 24\.x, or 26\.7 or later/, path);
  }
});
