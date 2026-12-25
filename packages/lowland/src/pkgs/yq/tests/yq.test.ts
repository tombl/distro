// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { yq } from "../../index.ts";
import pin from "../source.json" with { type: "json" };

test("yq reads, changes and converts files", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, yq(), options, { cpus: 2 });
  assert.match(await guest.text(["yq", "--version"]), new RegExp(` version v${pin.version}\n`));

  await guest.fs.writeTextFile("/tmp/in.yml", "# kept\nanswer: 41\nlist: [b, a]\n");
  await guest.text(["yq", "-i", ".answer += 1 | .list |= sort", "in.yml"]);
  assert.equal(await guest.fs.readTextFile("/tmp/in.yml"), "# kept\nanswer: 42\nlist: [a, b]\n");

  const json = await guest.text(["yq", "-o=json", ".", "in.yml"]);
  assert.deepEqual(JSON.parse(json), { answer: 42, list: ["a", "b"] });

  const cases: [name: string, input: string][] = [
    ["in.toml", "[a]\nb = 7\n"],
    ["in.xml", "<a><b>7</b></a>\n"],
    ["in.ini", "[a]\nb = 7\n"],
    ["in.json", '{"a": {"b": 7}}\n'],
  ];
  for (const [name, input] of cases)
    await t.test(`reads ${name}`, async () => {
      await guest.fs.writeTextFile(`/tmp/${name}`, input);
      assert.equal(await guest.text(["yq", "-oy", ".a.b", name]), "7\n");
    });

  await t.test("says where a file is wrong", async () => {
    await guest.fs.writeTextFile("/tmp/broken.yml", "a: [\n");
    const { status, stderr } = await guest.run(["yq", ".", "/tmp/broken.yml"]);
    assert.equal(status.code, 1);
    assert.match(new TextDecoder().decode(stderr), /broken\.yml.* at L2\.C1: /);
  });
});
