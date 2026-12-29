// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { jq } from "../../index.ts";

test("jq filters JSON", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, jq(), options);

  const cases: [name: string, args: string[], input: string, output: string][] = [
    ["sorts keys", ["-cS", "."], '{"b":2,"a":1}', '{"a":1,"b":2}\n'],
    ["reads a field", ["-r", ".name"], '{"name":"bob","age":3}', "bob\n"],
    ["selects", ["-c", "map(select(. % 2 == 0))"], "[1,2,3,4,5,6]", "[2,4,6]\n"],
    ["makes strings", ["-r", '"\\(.who) x\\(.n)"'], '{"who":"world","n":3}', "world x3\n"],
    ["adds", ["[.items[].v] | add"], '{"items":[{"v":10},{"v":20}]}', "30\n"],
    [
      "keeps the digits of large numbers",
      ["."],
      "100000000000000000001",
      "100000000000000000001\n",
    ],
    ["prints short decimals", [".[0] + .[1]"], "[0.25, 1.5]", "1.75\n"],
    // The bundled Oniguruma.
    ["matches expressions", ["-r", 'capture("(?<d>\\\\d+)").d'], '"abc 123"', "123\n"],
    ["knows the time", ["-r", "todate"], "0", "1970-01-01T00:00:00Z\n"],
  ];
  for (const [name, args, input, output] of cases)
    await t.test(name, async () => {
      await guest.fs.writeTextFile("/tmp/input", input);
      assert.equal(await guest.text(["jq", ...args, "input"]), output);
    });

  // 11 MB, which takes more than the default 256 MiB.
  await t.test("reads a large file", async () => {
    const rows = Array.from({ length: 350_000 }, (_, i) => ({ id: i, v: [i, i] }));
    await guest.fs.writeTextFile("/tmp/large", JSON.stringify(rows));
    assert.equal(
      await guest.text(["jq", "-c", "[length, .[-1].v[1]]", "large"]),
      "[350000,349999]\n",
    );
  });

  await t.test("rejects invalid JSON", async () => {
    await guest.fs.writeTextFile("/tmp/input", '{"broken":');
    const { status, stderr } = await guest.run(["jq", ".", "/tmp/input"]);
    assert.equal(status.code, 5);
    assert.match(new TextDecoder().decode(stderr), /parse error/);
  });
});
