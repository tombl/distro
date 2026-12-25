// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { ninja } from "../../index.ts";

const BUILD = `rule join
  command = cat $in > $out && echo $out >> log
rule fail
  command = echo broken; exit 3
build ab: join a b
build abc: join ab c
build bad: fail
default abc
`;

test("ninja builds what changed, in order", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, ninja(), options, { cpus: 2 });
  assert.equal(await guest.text(["ninja", "--version"]), `${ninja().version}\n`);
  await guest.fs.writeTextFile("/tmp/build.ninja", BUILD);
  await guest.sh("echo 1 > a; echo 2 > b; echo 3 > c; ninja");
  assert.equal(await guest.sh("cat abc log"), "1\n2\n3\nab\nabc\n");

  assert.match(await guest.sh("ninja"), /no work to do/);
  await guest.sh("rm log; sleep 0.1; echo 4 > c; ninja");
  assert.equal(await guest.sh("cat abc log"), "1\n2\n4\nabc\n");

  const { status, stdout } = await guest.run(["ninja", "bad"], { cwd: "/tmp" });
  assert.notEqual(status.code, 0);
  assert.match(new TextDecoder().decode(stdout), /FAILED: .*bad[^]*broken/);

  await t.test("many commands at once", async () => {
    const steps = Array.from({ length: 200 }, (_, i) => `build out/${i}: touch\n`);
    await guest.fs.writeTextFile(
      "/tmp/many.ninja",
      `rule touch\n  command = echo $out > $out\n${steps.join("")}`,
    );
    await guest.sh("ninja -j 8 -f many.ninja");
    assert.equal((await guest.sh("cat out/* | sort -u | wc -l")).trim(), "200");
  });
});
