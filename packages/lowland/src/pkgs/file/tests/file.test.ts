// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { gzipSync } from "node:zlib";
import { exec, file as text, merge, tree } from "../../../build/index.ts";
import { file, lib, zlib } from "../../index.ts";

test("file recognises data with its own database", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, file(), options);
  await guest.fs.writeTextFile("/tmp/text", "hello, this is plain text\n");
  await guest.fs.writeFile("/tmp/gzip", gzipSync("plain text inside\n"));
  await guest.fs.writeTextFile("/tmp/script", "#!/bin/sh\necho hello\n");
  assert.equal(await guest.text(["file", "-b", "text"]), "ASCII text\n");
  assert.match(await guest.text(["file", "-b", "gzip"]), /^gzip compressed data/);
  assert.match(await guest.text(["file", "-b", "script"]), /shell script/);
  assert.match(await guest.text(["file", "-b", "/usr/bin/file"]), /WebAssembly/);
  assert.equal(await guest.text(["file", "-b", "--mime-type", "gzip"]), "application/gzip\n");
});

test("a program links libmagic", async (t) => {
  const { options } = await fixture(t);
  const source = `
#include <magic.h>
#include <stdio.h>
int main(void)
{
	magic_t magic = magic_open(MAGIC_NONE);
	if (!magic || magic_load(magic, NULL))
		return 1;
	puts(magic_file(magic, "/magic"));
	magic_close(magic);
	return 0;
}
`;
  const program = exec({
    label: "file-link",
    root: merge(lib.seed, file(), zlib(), tree({ "/magic.c": text(source) })),
    env: lib.BUILD_ENV,
    argv: ["cc", "-Wall", "-Werror", "-o", "/out", "/magic.c", "-lmagic", "-lz"],
  });
  const guest = await boot(t, merge(file(), tree({ "/magic": program })), options);
  assert.match(await guest.text(["/magic"]), /^WebAssembly /);
});
