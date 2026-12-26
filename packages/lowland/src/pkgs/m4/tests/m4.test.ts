// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { m4 } from "../../index.ts";

test("m4 expands macros", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, m4(), options);
  assert.match(await guest.text(["m4", "--version"]), /^m4 \(GNU M4\) 1\.4\.\d+\n/);

  const cases: [name: string, input: string, output: string][] = [
    ["definitions", "define(`x', `[$1|$2|$#]')x(a, b, c)", "[a|b|3]"],
    ["arithmetic", "eval(2 ** 10 + 7 % 4) eval(255, 16)", "1027 ff"],
    ["recursion", "define(`n', `ifelse($1, 0, 0, `incr(n(decr($1)))')')n(200)", "200"],
    ["diversions", "divert(1)last divert(0)first undivert(1)", "first last "],
    [
      "regular expressions",
      "patsubst(`a1b22', `[0-9]+', `<\\&>') regexp(`GNU', `U')",
      "a<1>b<22> 2",
    ],
    ["formats", "format(`%05d %.3f %s', 42, 3.14159, text)", "00042 3.142 text"],
    ["commands", "syscmd(`echo one')esyscmd(`echo two; exit 3')sysval", "one\ntwo\n3"],
  ];
  for (const [name, input, output] of cases)
    await t.test(name, async () => {
      await guest.fs.writeTextFile("/tmp/input", input);
      assert.equal(await guest.text(["m4", "input"]), output);
    });

  await t.test("frozen state", async () => {
    await guest.fs.writeTextFile("/tmp/define", "define(`kept', `value')");
    await guest.fs.writeTextFile("/tmp/use", "kept");
    assert.equal(await guest.sh("m4 -F state define; m4 -R state use"), "value");
  });

  // Autoconf reads these to rerun itself when an included file changes.
  await t.test("traces", async () => {
    await guest.fs.writeTextFile("/tmp/input", "define(`f', `')f(a)f(b)");
    const { stderr } = await guest.run(["m4", "--trace=f", "--debug=aflq", "/tmp/input"]);
    assert.equal(
      new TextDecoder().decode(stderr),
      "m4trace:/tmp/input:1: -1- f(`a')\nm4trace:/tmp/input:1: -1- f(`b')\n",
    );
  });
});
