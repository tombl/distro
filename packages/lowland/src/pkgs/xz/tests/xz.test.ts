// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { exec, file, merge, tree } from "../../../build/index.ts";
import { lib, xz } from "../../index.ts";

const numbers = Array.from({ length: 4000 }, (_, i) => `${i + 1}\n`).join("");

test("xz round-trips data and rejects a damaged stream", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, xz(), options);
  await guest.fs.writeTextFile("/tmp/data", numbers);
  await guest.text(["xz", "-k", "data"]);
  const compressed = await guest.fs.readFile("/tmp/data.xz");
  assert.ok(compressed.length < numbers.length / 4);
  assert.equal(await guest.text(["xz", "-dc", "data.xz"]), numbers);

  await guest.fs.writeFile("/tmp/short.xz", compressed.subarray(0, 64));
  const { status, stderr } = await guest.run(["xz", "-dc", "/tmp/short.xz"]);
  assert.equal(status.code, 1);
  assert.match(new TextDecoder().decode(stderr), /Unexpected end of input/);
});

test("xz can use the memory its highest level needs", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, xz(), options);
  await guest.fs.writeTextFile("/tmp/data", numbers);
  await guest.text(["xz", "-9", "data"]);
  assert.equal(await guest.text(["xz", "-dc", "data.xz"]), numbers);
});

test("a program links liblzma", async (t) => {
  const { options } = await fixture(t);
  const source = `
#include <lzma.h>
#include <stdio.h>
int main(void)
{
	puts(lzma_version_string());
	return 0;
}
`;
  const linked = exec({
    label: "xz-link",
    root: merge(lib.seed, xz().dev, tree({ "/version.c": file(source) })),
    env: lib.BUILD_ENV,
    argv: ["cc", "-Wall", "-Werror", "-o", "/out", "/version.c", "-llzma"],
  });
  const guest = await boot(t, tree({ "/version": linked }), options);
  assert.equal(await guest.text(["/version"]), "5.6.4\n");
});
