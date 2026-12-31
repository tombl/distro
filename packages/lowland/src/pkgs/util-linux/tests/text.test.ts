// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { run, start } from "./helpers.ts";

const UUID4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\n$/;

test("util-linux works on text, files and names", async (t) => {
  const guest = await start(t);

  const filters: [argv: string[], input: string | Uint8Array<ArrayBuffer>, output: string][] = [
    [["column", "-t"], "name age\nx 1\n", "name  age\nx     1\n"],
    [["hexdump", "-v", "-e", '/1 "%02x"'], new Uint8Array([0, 1, 0x41, 0xff]), "000141ff"],
    [["rev"], "hello\n", "olleh\n"],
    [["colrm", "2", "4"], "abcdef\n", "aef\n"],
  ];
  for (const [argv, input, output] of filters)
    await t.test(argv.join(" "), async () =>
      assert.deepEqual(await run(guest, argv, { input }), { out: output, err: "", status: 0 }),
    );

  await t.test("getopt puts options in order and quotes them", async () => {
    const options = ["-o", "ab:c", "--long", "alpha,beta:"];
    assert.equal(
      await guest.text(["getopt", ...options, "--", "-a", "-b", "val", "--alpha", "foo"]),
      " -a -b 'val' --alpha -- 'foo'\n",
    );
  });

  await t.test("ul formats with terminfo", async () => {
    const { out, status } = await run(guest, ["ul"], {
      input: "X\b_\n",
      env: { TERM: "linux" },
    });
    assert.equal(status, 0);
    assert.match(out, /X/);
  });

  await t.test("look finds words by their start", async () => {
    await guest.fs.writeTextFile("/tmp/words", "apple\napply\nbanana\ncherry\n");
    assert.equal(await guest.text(["look", "app", "words"]), "apple\napply\n");
    // It reads the file into memory. This one is longer than a page, and its
    // last line doesn't end.
    const keys = Array.from({ length: 10_000 }, (_, i) => `key${String(i).padStart(4, "0")}`);
    await guest.fs.writeTextFile("/tmp/keys", keys.join("\n"));
    assert.equal((await guest.text(["look", "key9999", "keys"])).trimEnd(), "key9999");
    await guest.fs.writeTextFile("/tmp/empty", "");
    assert.notEqual((await run(guest, ["look", "key", "empty"])).status, 0);
  });

  await t.test("cal shows a month", async () => {
    const month = await guest.text(["cal", "7", "2026"]);
    assert.match(month, /July 2026/);
    assert.match(month, /31/);
  });

  await t.test("namei lists what a path goes through", async () => {
    await guest.fs.mkdir("/tmp/directory");
    await guest.fs.writeTextFile("/tmp/directory/leaf", "x\n");
    const names = await guest.text(["namei", "/tmp/directory/leaf"]);
    assert.match(names, /^f: \/tmp\/directory\/leaf$/m);
    assert.match(names, /d tmp$/m);
    assert.match(names, /- leaf$/m);
  });

  await t.test("whereis finds a program", async () => {
    assert.match(
      await guest.text(["whereis", "-b", "-B", "/usr/bin", "-f", "cal"]),
      /\/usr\/bin\/cal/,
    );
  });

  await t.test("rename changes a part of each name", async () => {
    await guest.sh("mkdir names; touch names/a.txt names/b.txt");
    await guest.text(["rename", ".txt", ".md", "names/a.txt", "names/b.txt"]);
    assert.equal(await guest.text(["ls", "names"]), "a.md\nb.md\n");
  });

  await t.test("uuidgen and mcookie make unique names", async () => {
    const uuids = [await guest.text(["uuidgen"]), await guest.text(["uuidgen"])];
    for (const uuid of uuids) assert.match(uuid, UUID4);
    assert.notEqual(uuids[0], uuids[1]);
    assert.match((await run(guest, ["uuidparse"], { input: uuids[0] })).out, /random/i);

    const cookies = [await guest.text(["mcookie"]), await guest.text(["mcookie"])];
    for (const cookie of cookies) assert.match(cookie, /^[0-9a-f]{32}\n$/);
    assert.notEqual(cookies[0], cookies[1]);
  });
});
