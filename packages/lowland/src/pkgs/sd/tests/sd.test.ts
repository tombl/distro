// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox, lib, sd } from "../../index.ts";

test("sd replaces text in files and pipes", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), sd()), options, { cpus: 2 });

  await t.test("files change in place and keep their mode", async () => {
    await guest.sh(`
      printf 'one before\\nbefore two\\n' > a.txt
      printf 'before\\n' > b.txt
      printf 'other\\n' > c.txt
      chmod 750 a.txt
      sd before after a.txt b.txt c.txt
    `);
    assert.equal(
      await guest.sh("cat a.txt b.txt c.txt; stat -c %a a.txt; ls"),
      "one after\nafter two\nafter\nother\n750\na.txt\nb.txt\nc.txt\n",
    );
  });

  await t.test("captures, by number and by name", async () => {
    const swap = await guest.run(["sd", String.raw`(\w+), (\w+)`, "$2 $1"], {
      input: "Doe, Jane\nRoe, Max\n",
    });
    assert.equal(new TextDecoder().decode(swap.stdout), "Jane Doe\nMax Roe\n");
    const named = await guest.run(["sd", String.raw`(?P<price>\d+)\$`, "$$\${price}"], {
      input: "12$\n",
    });
    assert.equal(new TextDecoder().decode(named.stdout), "$12\n");
  });

  await t.test("fixed strings, a limit, and matches across lines", async () => {
    assert.equal(await guest.sh("echo 1.2.3 | sd -F . -"), "1-2-3\n");
    assert.equal(await guest.sh("echo aaa | sd -n 2 a b"), "bba\n");
    assert.equal(await guest.sh("printf 'a\\nb\\n' | sd -A '\\n' ,"), "a,b,");
  });

  await t.test("a preview leaves the file alone", async () => {
    assert.equal(await guest.text(["sd", "-p", "other", "new", "/tmp/c.txt"]), "new\n");
    assert.equal(await guest.fs.readTextFile("/tmp/c.txt"), "other\n");
  });

  await t.test("a missing file is an error, and no other file changes", async () => {
    const { status } = await guest.run(["sd", "other", "new", "c.txt", "none"], { cwd: "/tmp" });
    assert.equal(status.code, 1);
    assert.equal(await guest.fs.readTextFile("/tmp/c.txt"), "other\n");
  });

  await t.test("the help fits the terminal", async () => {
    const process = await guest.spawn(["sd", "--help"], { terminal: { rows: 24, columns: 50 } });
    const lines = (await new Response(process.stdout).text()).split("\r\n");
    assert.ok((await process.status).success);
    // Wrapped to this width, not to the 100 columns it takes without one. The usage never is.
    const wide = lines.filter((line) => line.length > 50 && !line.startsWith("Usage: "));
    assert.deepEqual(wide, []);
    assert.ok(lines.length > 40);
  });
});
