// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox, lib, ripgrep } from "../../index.ts";

test("rg searches files and directories", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), ripgrep()), options, { cpus: 2 });
  assert.match(await guest.text(["rg", "--version"]), /^ripgrep 15\.2\.0\n/);
  await guest.sh(`
    mkdir -p work/sub
    printf 'alpha\\nneedle\\nomega\\n' > work/input.txt
    printf 'a needle\\n' > work/sub/more.txt
    printf 'needle\\n' > work/skipped.txt
    echo skipped.txt > work/.ignore
  `);
  assert.equal(await guest.text(["rg", "-n", "needle", "work/input.txt"]), "2:needle\n");
  assert.equal(
    await guest.text(["rg", "--sort=path", "needle", "work"]),
    "work/input.txt:needle\nwork/sub/more.txt:a needle\n",
  );
  assert.equal(await guest.sh("printf 'one\\ntwo\\n' | rg -o 't.*'"), "two\n");
  assert.equal((await guest.run(["rg", "absent", "/tmp/work"])).status.code, 1);

  await t.test("--mmap says that it can't work here", async () => {
    const { status, stderr } = await guest.run(["rg", "--mmap", "needle", "/tmp/work"]);
    assert.equal(status.code, 2);
    assert.match(new TextDecoder().decode(stderr), /--mmap is not supported on wasm32 Linux/);
  });
});
