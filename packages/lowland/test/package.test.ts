// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import * as pkgs from "../src/pkgs/index.ts";

test("the npm package boots a machine and has the same recipes", async (t) => {
  const project = await mkdtemp(join(tmpdir(), "lowland-package-"));
  t.after(() => rm(project, { recursive: true, force: true }));
  const run = (command: string, args: string[], cwd = project) =>
    execFileSync(command, args, { cwd, encoding: "utf8" });

  const archive = join(project, "lowland.tgz");
  run("pnpm", ["pack", "--out", archive], join(import.meta.dirname, ".."));
  const modules = join(project, "node_modules");
  await mkdir(modules);
  run("tar", ["-xf", archive, "-C", modules]);
  await rename(join(modules, "package"), join(modules, "lowland"));

  await symlink(
    await realpath(join(import.meta.dirname, "../node_modules/aws4fetch")),
    join(modules, "aws4fetch"),
  );

  const manifest = JSON.parse(await readFile(join(modules, "lowland/package.json"), "utf8"));
  await writeFile(
    join(project, "boot.mjs"),
    `
    for (const path of ${JSON.stringify(Object.keys(manifest.exports))})
      await import(path.replace(".", "lowland"));
    const { bootMachine } = await import("lowland/machine");
    const { guestAgent } = await import("lowland/guest");
    const agent = guestAgent();
    const machine = await bootMachine({ cpus: 1, plugins: [agent] });
    const guest = await agent.init(machine);
    process.stdout.write(await guest.fs.readTextFile("/proc/version"));
    process.exit();`,
  );
  assert.match(run(process.execPath, ["boot.mjs"]), /^Linux version /);

  const cli = join(modules, "lowland", manifest.bin.lowland);
  await writeFile(
    join(project, "hello.mjs"),
    `import { file } from "lowland/build"; export default file("hello\\n");`,
  );
  const args = ["build", "--no-cache", "./hello.mjs", "--store", "store", "-o", "-"];
  assert.equal(run(process.execPath, [cli, ...args]), "hello\n");

  // Its patches are there, and nothing was lost when its recipes were compiled.
  const packed = await import(
    pathToFileURL(join(modules, "lowland", manifest.exports["./pkgs"].default)).href
  );
  assert.deepEqual(Object.keys(packed).sort(), Object.keys(pkgs).sort());
  const [from_package, from_source] = [identities(), identities()];
  for (const [name, recipe] of Object.entries(pkgs))
    if (typeof recipe === "function" && recipe !== pkgs.Package)
      assert.equal(
        await from_package(packed[name]()),
        await from_source((recipe as () => pkgs.Package)()),
        name,
      );
});

/** Names what artifacts are made from, down to the bytes of each patch, without building them. */
function identities() {
  const known = new Map<object, Promise<string>>();
  const sha256 = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");
  const visit = async (value: unknown): Promise<string> => {
    if (value instanceof URL)
      return value.protocol === "file:" ? sha256(await readFile(value)) : value.href;
    if (value instanceof Uint8Array) return sha256(value);
    if (value instanceof Blob) return sha256(new Uint8Array(await value.arrayBuffer()));
    if (typeof value !== "object" || value === null) return `${typeof value}:${String(value)}`;
    if ("source" in value) return identity(value.source as object);
    const entries = await Promise.all(
      Object.entries(value).map(async ([key, item]) => [key, await visit(item)]),
    );
    return sha256(JSON.stringify(entries));
  };
  const identity = (source: object) => {
    let found = known.get(source);
    if (!found) known.set(source, (found = visit(source)));
    return found;
  };
  return visit;
}
