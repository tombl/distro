// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox, grep, lib } from "../../index.ts";

test("grep finds lines", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, grep(), options);
  assert.match(await guest.text(["grep", "--version"]), /^grep \(GNU grep\) 3\.11\n/);

  const cases: [name: string, args: string[], input: string, output: string][] = [
    ["fixed strings", ["-F", "a.b"], "a.b\naxb\n", "a.b\n"],
    ["basic expressions", ["^a\\{3\\}$"], "aa\naaa\n", "aaa\n"],
    ["extended expressions", ["-E", "cat|fish"], "cat\ndog\nfish\n", "cat\nfish\n"],
    ["back references", ["-E", "(.)\\1"], "abc\nabb\n", "abb\n"],
    ["counts", ["-c", "x"], "x\ny\nx\nx\n", "3\n"],
    ["only the match", ["-oE", "[a-z]+"], "key=value\n", "key\nvalue\n"],
    ["lines that don't match", ["-v", "drop"], "keep\ndrop\nkeep\n", "keep\nkeep\n"],
  ];
  for (const [name, args, input, output] of cases)
    await t.test(name, async () => {
      await guest.fs.writeTextFile("/tmp/input", input);
      assert.equal(await guest.text(["grep", ...args, "input"]), output);
    });

  await t.test("searches directories", async () => {
    await guest.fs.mkdir("/tmp/tree/sub", { recursive: true });
    await guest.fs.writeTextFile("/tmp/tree/a", "needle here\n");
    await guest.fs.writeTextFile("/tmp/tree/sub/b", "nothing\n");
    await guest.fs.writeTextFile("/tmp/tree/sub/c", "needle again\n");
    const found = await guest.text(["grep", "-rl", "needle", "tree"]);
    assert.deepEqual(found.trim().split("\n").sort(), ["tree/a", "tree/sub/c"]);
  });

  await t.test("exits with 1 when nothing matches", async () => {
    const { status } = await guest.run(["grep", "-q", "absent", "/tmp/input"]);
    assert.equal(status.code, 1);
  });
});

test("egrep and fgrep run grep", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), grep()), options);
  for (const command of ["egrep 'b|c'", "fgrep b"]) {
    const { status, stdout, stderr } = await guest.run(["sh", "-c", `echo b | ${command}`]);
    assert.ok(status.success);
    assert.equal(new TextDecoder().decode(stdout), "b\n");
    // GNU's scripts say so. BusyBox's commands don't.
    assert.match(new TextDecoder().decode(stderr), /obsolescent/);
  }
});
