// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { Screen } from "../../../../test/guest/screen.ts";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { ncdu } from "../../index.ts";

test("ncdu sizes a directory, and deletes from it", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, ncdu(), options);
  assert.equal(await guest.text(["ncdu", "--version"]), "ncdu 1.22\n");
  await guest.fs.mkdir("/tmp/top/large", { recursive: true });
  await guest.fs.writeFile("/tmp/top/large/data", new Uint8Array(3 * 1024 ** 2));
  await guest.fs.writeFile("/tmp/top/small", new Uint8Array(20 * 1024));

  const exported = JSON.parse(await guest.text(["ncdu", "-0", "-o", "-", "top"]));
  const [, large] = exported[3].filter(Array.isArray).flat();
  assert.deepEqual([large.name, large.asize], ["data", 3 * 1024 ** 2]);

  const child = await guest.spawn(["ncdu", "--apparent-size", "/tmp/top"], {
    env: { TERM: "xterm", LANG: "C.UTF-8" },
    terminal: { rows: 24, columns: 80 },
  });
  const screen = new Screen(child);
  await screen.expect(/3\.0 MiB[^\n]*\/large/);
  await screen.expect(/20\.0 KiB[^\n]*small/);
  // Open the larger directory, and delete the file in it, below the way back.
  await screen.type("\r");
  await screen.expect(/3\.0 MiB[^\n]*data/);
  await screen.type("jd");
  await screen.expect(/Are you sure/);
  // The way back is all that is left, and is drawn again as the question goes.
  await screen.type("h\r");
  await screen.expect(/\/\.\./);
  await screen.type("q");
  assert.equal((await child.status).code, 0);
  await screen.ended;
  for await (const { name } of guest.fs.readDir("/tmp/top/large")) assert.fail(name);
});
