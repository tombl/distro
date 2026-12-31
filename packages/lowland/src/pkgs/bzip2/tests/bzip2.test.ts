// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { exec, host, merge, tree } from "../../../build/index.ts";
import { bash, bzip2, lib } from "../../index.ts";

const numbers = Array.from({ length: 4000 }, (_, i) => `${i + 1}\n`).join("");

test("bzip2 round-trips data and rejects a damaged stream", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, bzip2(), options);
  await guest.fs.writeTextFile("/tmp/data", numbers);
  await guest.text(["bzip2", "-k", "data"]);
  const compressed = await guest.fs.readFile("/tmp/data.bz2");
  assert.ok(compressed.length < numbers.length / 2);
  assert.equal(await guest.text(["bzip2", "-dc", "data.bz2"]), numbers);
  assert.equal(await guest.text(["bzcat", "data.bz2"]), numbers);
  assert.equal(await guest.text(["bunzip2", "-c", "data.bz2"]), numbers);

  await guest.fs.writeFile("/tmp/short.bz2", compressed.subarray(0, 32));
  const { status } = await guest.run(["bzip2", "-dc", "/tmp/short.bz2"]);
  assert.equal(status.code, 2);
});

test("its scripts work, with BusyBox's shell and with Bash", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(bzip2(), bash()), options);
  await guest.sh("printf 'one\\ntwo\\n' | bzip2 > a.bz2; printf 'one\\nthree\\n' | bzip2 > b.bz2");
  for (const shell of ["sh", "bash"]) {
    const run = (command: string) => guest.sh(`${shell} /usr/bin/${command}`);
    assert.equal(await run("bzgrep t a.bz2"), "two\n", shell);
    assert.equal(await run("bzegrep '^(two|three)$' b.bz2"), "three\n", shell);
    assert.equal(await run("bzfgrep -c o a.bz2"), "2\n", shell);
    assert.match(await run("bzdiff a.bz2 b.bz2 || test $? = 1"), /^-two\n\+three$/m, shell);
    assert.equal(await run("bzcmp a.bz2 a.bz2"), "", shell);
    assert.equal(await run("bzmore a.bz2 < /dev/null | grep -c two"), "1\n", shell);
  }
});

test("bzip2recover saves the blocks before the damage", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, bzip2(), options);
  // At -1 a block holds 100 kB.
  await guest.fs.writeTextFile("/tmp/data", numbers.repeat(20));
  await guest.text(["bzip2", "-1", "data"]);
  const compressed = await guest.fs.readFile("/tmp/data.bz2");
  compressed.fill(0, compressed.length - 200);
  await guest.fs.writeFile("/tmp/data.bz2", compressed);
  const { status } = await guest.run(["bzip2recover", "data.bz2"], { cwd: "/tmp" });
  assert.ok(status.success);
  const first = await guest.text(["bzip2", "-dc", "rec00001data.bz2"]);
  assert.ok(first.length > 90_000 && numbers.repeat(20).startsWith(first));
});

test("a program links libbz2", async (t) => {
  const { options } = await fixture(t);
  const program = exec({
    label: "bzip2-link",
    root: merge(
      lib.seed,
      bzip2().dev,
      tree({ "/roundtrip.c": host(new URL("./roundtrip.c", import.meta.url)) }),
    ),
    env: lib.BUILD_ENV,
    argv: ["cc", "-Wall", "-Wextra", "-Werror", "-o", "/out", "/roundtrip.c", "-lbz2"],
  });
  const guest = await boot(t, tree({ "/roundtrip": program }), options);
  assert.equal(await guest.text(["/roundtrip"]), "1.0.8, 13-Jul-2019 round trip\n");
});
