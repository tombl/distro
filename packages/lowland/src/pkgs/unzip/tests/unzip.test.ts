// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox, lib, unzip } from "../../index.ts";

// Made with Python's zipfile: a/hello.txt is "hello\n", deflated.
const ARCHIVE = Buffer.from(
  "UEsDBBQAAAAIAAAAIVwgMDo2CAAAAAYAAAALAAAAYS9oZWxsby50eHTLSM3JyecCAFBLAQIUAxQAAAAIAAAAIVwg" +
    "MDo2CAAAAAYAAAALAAAAAAAAAAAAAACAAQAAAABhL2hlbGxvLnR4dFBLBQYAAAAAAQABADkAAAAxAAAAAAA=",
  "base64",
);

test("unzip lists, tests and extracts an archive", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), unzip()), options);
  // Not BusyBox's.
  assert.match(await guest.sh("unzip -v"), /^UnZip 6\.00 /);
  await guest.fs.writeFile("/tmp/a.zip", ARCHIVE);
  assert.match(await guest.text(["unzip", "-l", "a.zip"]), /\n +6 .* a\/hello\.txt\n/);
  assert.match(await guest.text(["unzip", "-t", "a.zip"]), /No errors detected/);
  await guest.text(["unzip", "-q", "a.zip"]);
  assert.equal(await guest.fs.readTextFile("/tmp/a/hello.txt"), "hello\n");

  const damaged = Uint8Array.from(ARCHIVE);
  // The first compressed byte, after the header and the name.
  damaged[30 + "a/hello.txt".length]! ^= 0xff;
  await guest.fs.writeFile("/tmp/bad.zip", damaged);
  const { status } = await guest.run(["unzip", "-t", "/tmp/bad.zip"]);
  assert.notEqual(status.code, 0);
});

test("unzip refuses files that overlap, as in a zip bomb", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, unzip(), options);
  // Two entries in the directory for the one file. The end record starts with
  // its signature and the number of the disk, then has both counts and the size.
  const end = ARCHIVE.length - 22;
  const start = ARCHIVE.readUInt32LE(end + 16);
  const directory = ARCHIVE.subarray(start, end);
  const record = Buffer.from(ARCHIVE.subarray(end));
  record.writeUInt16LE(2, 8);
  record.writeUInt16LE(2, 10);
  record.writeUInt32LE(2 * directory.length, 12);
  const bomb = Buffer.concat([ARCHIVE.subarray(0, start), directory, directory, record]);
  await guest.fs.writeFile("/tmp/bomb.zip", bomb);
  const { status, stdout, stderr } = await guest.run(["unzip", "-t", "/tmp/bomb.zip"]);
  assert.equal(status.code, 12);
  const output = Buffer.concat([stdout, stderr]).toString();
  assert.match(output, /overlapped components \(possible zip bomb\)/);
});
