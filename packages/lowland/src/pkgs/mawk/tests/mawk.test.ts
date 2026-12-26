// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { mawk } from "../../index.ts";

test("mawk runs programs, and commands from them", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, mawk(), options);
  assert.match(await guest.text(["mawk", "--version"]), /^mawk 1\.3\.4 20250131/);

  const cases: [name: string, program: string, output: string, input?: string][] = [
    ["splits fields", 'BEGIN { FS = ":" } { print $2, NF }', "b 3\n", "a:b:c\n"],
    ["reads from a command", 'BEGIN { "echo hello" | getline line; print line }', "hello\n"],
    ["writes to a command", 'BEGIN { print "two\\none" | "sort" }', "one\ntwo\n"],
    ["gets a command's status", 'BEGIN { print system("exit 3") }', "3\n"],
    [
      "closes a pipe and gets its status",
      'BEGIN { print "x" | "cat; exit 4"; print close("cat; exit 4") }',
      "x\n4\n",
    ],
    [
      "has several pipes open",
      `{ print | "sort -r"; "echo " $1 | getline copy; print copy | "cat >&2" }
      END { close("sort -r"); print "end" }`,
      "b\na\nend\n",
      "a\nb\n",
    ],
  ];
  for (const [name, program, output, input = ""] of cases)
    await t.test(name, async () => {
      await guest.fs.writeTextFile("/tmp/input", input);
      const { status, stdout } = await guest.run(["mawk", program, "/tmp/input"]);
      assert.equal(new TextDecoder().decode(stdout), output);
      assert.equal(status.code, 0);
    });
});
