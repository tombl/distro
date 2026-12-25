// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox, lib, tree } from "../../index.ts";

test("tree draws, filters and describes a directory", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), tree()), options);
  assert.match(await guest.sh("tree --version"), /^tree v2\.3\.2 /);
  await guest.sh(`
    mkdir -p top/src/deep top/empty
    echo hello >top/src/deep/file.c
    touch top/src/file10 top/src/file9 top/.hidden
    ln -s src/file9 top/link
  `);

  assert.equal(
    await guest.text(["tree", "--charset=UTF-8", "-v", "top"]),
    `top
├── empty
├── link -> src/file9
└── src
    ├── deep
    │\u00a0\u00a0 └── file.c
    ├── file9
    └── file10

4 directories, 4 files
`,
  );
  assert.equal(
    await guest.text(["tree", "-afi", "--noreport", "-P", "*.c", "--prune", "top"]),
    "top\ntop/src\ntop/src/deep\ntop/src/deep/file.c\n",
  );
  const [listing] = JSON.parse(await guest.text(["tree", "-Js", "top/src/deep"]));
  assert.deepEqual(listing.contents, [{ type: "file", name: "file.c", size: 6 }]);

  const { status } = await guest.run(["tree", "/missing"]);
  assert.notEqual(status.code, 0);
});
