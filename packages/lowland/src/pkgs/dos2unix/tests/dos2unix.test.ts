// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox, dos2unix, lib } from "../../index.ts";

test("dos2unix converts line endings", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), dos2unix()), options);
  // Not BusyBox's.
  assert.match(await guest.sh("dos2unix --version"), /^dos2unix 7\.5\.8 /);

  const convert = async (program: string, input: string | Uint8Array<ArrayBuffer>) => {
    await guest.fs.writeFile("/tmp/file", Buffer.from(input));
    await guest.text([program, "-q", "file"]);
    return Buffer.from(await guest.fs.readFile("/tmp/file"));
  };
  assert.equal(`${await convert("dos2unix", "a\r\nb\r\n")}`, "a\nb\n");
  assert.equal(`${await convert("unix2dos", "a\nb\n")}`, "a\r\nb\r\n");
  assert.equal(`${await convert("mac2unix", "a\rb\r")}`, "a\nb\n");
  assert.equal(`${await convert("unix2mac", "a\nb\n")}`, "a\rb\r");
  // UTF-16 with a byte order mark becomes UTF-8 without one.
  const utf16 = Buffer.from("\ufeffhéllo €\r\n", "utf16le");
  await guest.fs.writeFile("/tmp/file", utf16);
  await guest.sh("LC_ALL=C.UTF-8 dos2unix -q /tmp/file");
  assert.equal(await guest.fs.readTextFile("/tmp/file"), "héllo €\n");
  // Binary files are left alone.
  const binary = Buffer.from("\0\x01\r\n");
  assert.deepEqual(await convert("dos2unix", binary), binary);

  await guest.fs.writeTextFile("/tmp/file", "a\r\nb\nc\n");
  assert.match(await guest.text(["dos2unix", "-i", "file"]), /^ +1 +2 +0 +no_bom +text +file\n$/);
});
