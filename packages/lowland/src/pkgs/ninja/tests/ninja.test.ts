// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { suite } from "../../../../test/pkgs/suite.ts";
import { tree, union } from "../../../build/index.ts";
import { lib, ninja, python3 } from "../../index.ts";
import { adapt } from "../recipe.ts";
import pin from "../source.json" with { type: "json" };

test("ninja builds what changed", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, ninja(), options, { cpus: 2 });
  await guest.fs.writeTextFile(
    "/tmp/build.ninja",
    `rule upper
  command = tr a-z A-Z <$in >$out
rule join
  command = cat $in >$out
build one.up: upper one
build two.up: upper two
build all: join one.up two.up
`,
  );
  await guest.sh("echo one >one; echo two >two");
  assert.match(await guest.text(["ninja", "all"]), /\[3\/3\]/);
  assert.equal(await guest.fs.readTextFile("/tmp/all"), "ONE\nTWO\n");
  assert.match(await guest.text(["ninja", "all"]), /no work to do/);
  await guest.sh("sleep 1; echo three >two");
  assert.match(await guest.text(["ninja", "all"]), /\[2\/2\]/);
  assert.equal(await guest.fs.readTextFile("/tmp/all"), "ONE\nTHREE\n");

  await guest.fs.writeTextFile("/tmp/build.ninja", "rule no\n  command = exit 3\nbuild x: no\n");
  const { status, stdout } = await guest.run(["ninja", "x"], { cwd: "/tmp" });
  assert.notEqual(status.code, 0);
  assert.match(new TextDecoder().decode(stdout), /FAILED: .*x/);
});

test("ninja passes its own tests", async (t) => {
  const { options } = await fixture(t);
  const googletest = lib.source({
    url: "https://github.com/google/googletest/releases/download/v1.16.0/googletest-1.16.0.tar.gz",
    integrity: "sha256-eMZ2/GOIFSm/l7+dRZSNkFpmgz+/pTGOos10eMuY85k=",
  });
  const log = await suite(
    pin,
    {
      name: "ninja-check",
      src: union(lib.source(pin), tree({ "/googletest": googletest })),
      buildDeps: [python3(), ninja()],
      build: `
        ${adapt}
        # Death tests need fork(), and Ninja has none.
        sed -i '/define GTEST_HAS_DEATH_TEST 1/d' \\
          googletest/googletest/include/gtest/internal/gtest-port.h
        python3 configure.py --gtest-source-dir=googletest
        ninja ninja_test
        ./ninja_test >"$out/log" 2>&1 || { tail -n 80 "$out/log"; exit 1; }
      `,
    },
    options,
  );
  assert.match(log, /\[ {2}PASSED {2}\] [1-9]\d* tests/);
});
