// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox, lib, shfmt } from "../../index.ts";

test("shfmt formats shell scripts", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), shfmt()), options, { cpus: 2 });
  const messy = "if true;then\necho   ok\nfi\n";
  const tidy = "if true; then\n  echo ok\nfi\n";
  await guest.sh(`
    mkdir -p scripts/deep
    printf '${messy.replaceAll("\n", "\\n")}' | tee scripts/a.sh > scripts/deep/b.sh
    printf '${tidy.replaceAll("\n", "\\n")}' > scripts/tidy.sh
  `);
  assert.equal(await guest.text(["shfmt", "-i", "2", "scripts/a.sh"]), tidy);
  assert.equal(await guest.sh("shfmt -i 2 < scripts/a.sh"), tidy);

  await t.test("finds the scripts in a directory, and rewrites them", async () => {
    // It fails when it lists any, for use in a check.
    const { status, stdout } = await guest.run(["shfmt", "-i", "2", "-l", "scripts"], {
      cwd: "/tmp",
    });
    assert.equal(status.code, 1);
    assert.equal(new TextDecoder().decode(stdout), "scripts/a.sh\nscripts/deep/b.sh\n");
    await guest.text(["shfmt", "-i", "2", "-w", "scripts"]);
    assert.equal(await guest.fs.readTextFile("/tmp/scripts/deep/b.sh"), tidy);
    assert.equal(await guest.text(["shfmt", "-i", "2", "-l", "scripts"]), "");
  });

  await t.test("says where a script is wrong", async () => {
    await guest.fs.writeTextFile("/tmp/broken.sh", "if true; then\n");
    const { status, stderr } = await guest.run(["shfmt", "/tmp/broken.sh"]);
    assert.equal(status.code, 1);
    assert.match(new TextDecoder().decode(stderr), /broken\.sh:1:10: /);
  });
});
