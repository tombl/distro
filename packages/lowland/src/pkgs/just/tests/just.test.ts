// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { Screen } from "../../../../test/guest/screen.ts";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox, just, lib } from "../../index.ts";

const JUSTFILE = String.raw`
set unstable

name := "world"
system := ${"`uname -s`"}

# Say hello
hello who=name:
    @echo "hello {{who}} on {{system}}"

# Link the program
link: (compile "a") (compile "b")
    cat a.o b.o > program

compile unit:
    echo {{unit}} > {{unit}}.o

# Sum numbers
sum +numbers:
    #!/usr/bin/awk -f
    BEGIN { n = split("{{numbers}}", all, " "); for (i in all) sum += all[i]; print sum }

fails:
    @echo before
    @exit 7
    @echo after

hash:
    @echo {{blake3_file("data")}}

[cache(inputs = "data")]
[script("sh")]
cached:
    echo ran >> runs

[script("sh")]
wait:
    trap 'echo cleaned up; exit 3' INT TERM
    sleep 100 &
    echo waiting
    wait
`;

test("just runs recipes", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), just()), options, { cpus: 2 });
  assert.equal(await guest.text(["just", "--version"]), "just 1.60.0\n");
  await guest.fs.writeTextFile("/tmp/justfile", JUSTFILE);

  await t.test("--list has the recipes, their parameters and comments", async () => {
    const list = await guest.text(["just", "--list"]);
    assert.match(list, /^ +hello who=name +# Say hello$/m);
    assert.match(list, /^ +sum \+numbers +# Sum numbers$/m);
  });

  await t.test("parameters, variables and backticks", async () => {
    assert.equal(await guest.text(["just", "hello"]), "hello world on Linux\n");
    assert.equal(await guest.text(["just", "name=you", "hello"]), "hello you on Linux\n");
    assert.equal(await guest.text(["just", "hello", "me"]), "hello me on Linux\n");
  });

  await t.test("dependencies run first", async () => {
    assert.equal(await guest.sh("just --quiet link; cat program"), "a\nb\n");
  });

  await t.test("a recipe in another language", async () => {
    assert.equal(await guest.text(["just", "sum", "1", "20", "300"]), "321\n");
  });

  await t.test("a failing command stops its recipe, and is just's status", async () => {
    const { status, stdout, stderr } = await guest.run(["just", "fails"], { cwd: "/tmp" });
    assert.equal(status.code, 7);
    assert.equal(new TextDecoder().decode(stdout), "before\n");
    assert.match(new TextDecoder().decode(stderr), /recipe `fails` failed .* exit code 7/i);
  });

  // The patch has just read the files it hashes.
  await t.test("files hash as b3sum has it", async () => {
    await guest.sh("yes | head -c 100000 > data");
    assert.equal(
      await guest.text(["just", "hash"]),
      "d90ec78e79701046dba99e1c3242198d606a380715aa11add1cd9d47ea219731\n",
    );
  });

  await t.test("a cached recipe runs again when its input changes", async () => {
    assert.equal(await guest.sh("just -q cached; just -q cached; cat runs"), "ran\n");
    assert.equal(await guest.sh("echo >> data; just -q cached; cat runs"), "ran\nran\n");
  });

  await t.test("Ctrl+C reaches the recipe, and just waits for it", async () => {
    const process = await guest.spawn(["just", "wait"], { cwd: "/tmp", terminal: true });
    const screen = new Screen(process);
    await screen.expect(/waiting\r\n/);
    await screen.type("\x03");
    await screen.expect(/cleaned up\r\n/);
    // The recipe ended on its own, so its status counts.
    assert.equal((await process.status).code, 3);
  });

  await t.test("just passes SIGTERM on to the recipe", async () => {
    const output = await guest.sh(`
      just wait > output 2>&1 &
      until grep -q waiting output; do sleep 0.1; done
      kill -TERM $!
      status=0; wait $! || status=$?
      cat output
      echo "status $status"
    `);
    assert.match(output, /^waiting\ncleaned up\n/);
    assert.match(output, /^status 3$/m);
  });
});
