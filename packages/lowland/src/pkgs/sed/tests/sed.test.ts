// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox, lib, sed } from "../../index.ts";

test("sed edits streams and files", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, sed(), options);
  assert.match(await guest.text(["sed", "--version"]), /^sed \(GNU sed\) 4\.9\n/);

  const cases: [name: string, args: string[], input: string, output: string][] = [
    ["substitutes once", ["s/a/b/"], "a a a\n", "b a a\n"],
    ["substitutes globally", ["s/a/b/g"], "a a a\n", "b b b\n"],
    ["prints a range", ["-n", "2,3p"], "1\n2\n3\n4\n", "2\n3\n"],
    ["deletes by pattern", ["/drop/d"], "keep\ndrop me\nkeep\n", "keep\nkeep\n"],
    ["matches extended expressions", ["-E", "s/(foo|baz)bar/\\1-x/"], "foobar\n", "foo-x\n"],
    ["runs scripts in order", ["-e", "s/one/two/", "-e", "s/two/three/"], "one\n", "three\n"],
    // GNU extensions.
    ["changes case", ["s/\\w\\+/\\u&/g"], "one two\n", "One Two\n"],
    ["reads records that end in NUL", ["-z", "s/\\n/,/g"], "a\nb\n", "a,b,"],
  ];
  for (const [name, args, input, output] of cases)
    await t.test(name, async () => {
      await guest.fs.writeTextFile("/tmp/input", input);
      assert.equal(await guest.text(["sed", ...args, "input"]), output);
    });

  await t.test("edits a file in place and keeps a backup", async () => {
    await guest.fs.writeTextFile("/tmp/colours", "red\ngreen\nblue\n");
    await guest.text(["sed", "-i.old", "s/green/GREEN/", "colours"]);
    assert.equal(await guest.fs.readTextFile("/tmp/colours"), "red\nGREEN\nblue\n");
    assert.equal(await guest.fs.readTextFile("/tmp/colours.old"), "red\ngreen\nblue\n");
  });
});

test("sed takes the place of BusyBox's, and its e command runs a shell", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), sed()), options);
  assert.equal(await guest.sh("echo 'echo ran' | sed e"), "ran\n");
  assert.match(await guest.sh("sed --version"), /GNU sed/);
});
