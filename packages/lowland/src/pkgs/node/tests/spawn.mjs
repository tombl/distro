// SPDX-License-Identifier: MIT
// Exits with an error if starting a program changes anything in the process that
// starts it, or doesn't find the program where execvp() would.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";

// Workers start programs with an environment of their own at the same time.
process.env.KEPT = "main";
const workers = [1, 2].map(
  (id) =>
    new Worker(
      `const { spawnSync } = require("node:child_process");
      const env = { PATH: process.env.PATH, KEPT: "worker ${id}" };
      for (let i = 0; i < 25; i++) {
        const { stdout } = spawnSync("sh", ["-c", "echo $KEPT"], { env, encoding: "utf8" });
        if (stdout !== env.KEPT + "\\n") throw new Error("the program got " + stdout);
      }`,
      { eval: true },
    ),
);
let running = workers.length;
const exits = workers.map(async (worker) => {
  const [code] = await once(worker, "exit");
  running--;
  return code;
});
let wrong = 0;
for (let i = 0; running > 0; i++) {
  if (process.env.KEPT !== "main") wrong++;
  process.env.CHANGES = String(i);
  await new Promise((resolve) => setImmediate(resolve));
}
assert.deepEqual(await Promise.all(exits), [0, 0]);
assert.equal(wrong, 0, `KEPT was wrong ${wrong} times`);
assert.equal(process.env.KEPT, "main");
assert.equal(spawnSync("sh", ["-c", "echo $KEPT"], { encoding: "utf8" }).stdout, "main\n");

// A program is looked up in the PATH that it gets.
const root = mkdtempSync(join(tmpdir(), "spawn-"));
for (const [name, mode] of [
  ["first", 0o644],
  ["second", 0o755],
  ["here", 0o755],
]) {
  mkdirSync(join(root, name));
  writeFileSync(join(root, name, "tool"), `#!/bin/sh\necho ${name}\n`);
  chmodSync(join(root, name, "tool"), mode);
}
const [first, second, here] = ["first", "second", "here"].map((name) => join(root, name));
function start(file, PATH, cwd = root) {
  const env = PATH === undefined ? {} : { PATH };
  const { error, stdout } = spawnSync(file, [], { cwd, env, encoding: "utf8" });
  return error?.code ?? stdout.trim();
}
assert.equal(start("tool", second), "second");
assert.equal(start("tool", `/missing:${second}:${here}`), "second");
assert.equal(start("tool", `${second}/tool:${here}`), "here");
// One that can't be executed doesn't end the search, but is the error at its end.
assert.equal(start("tool", `${first}:${second}`), "second");
assert.equal(start("tool", `${first}:/missing`), "EACCES");
assert.equal(start("tool", "/missing"), "ENOENT");
assert.equal(start("tool", undefined), "ENOENT");
assert.equal(start("tool".repeat(100), second), "ENAMETOOLONG");
// An empty entry is the working directory.
for (const PATH of ["", ":/missing", "/missing:", "/missing::/other"]) {
  assert.equal(start("tool", PATH, here), "here", PATH);
}
// A name with a slash isn't looked up.
assert.equal(start("./tool", second, here), "here");
assert.equal(start("here/tool", second), "here");
assert.equal(start(join(first, "tool"), second), "EACCES");
assert.equal(start(join(root, "tool"), second), "ENOENT");

// Another user for the program doesn't change who the process is.
if (process.getuid() === 0) {
  const { stdout } = spawnSync("id", ["-u"], { uid: 1000, gid: 1000, encoding: "utf8" });
  assert.equal(stdout, "1000\n");
  assert.deepEqual([process.getuid(), process.getgid()], [0, 0]);
}
