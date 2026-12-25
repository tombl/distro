// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { unison } from "../../index.ts";

test("unison synchronizes directories", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, unison(), options);
  const sync = async (...args: string[]) => {
    const { status, stdout, stderr } = await guest.run(["unison", "-batch", ...args], {
      cwd: "/tmp",
      env: { HOME: "/tmp" },
    });
    const output = new TextDecoder().decode(stdout) + new TextDecoder().decode(stderr);
    return { code: status.code, output };
  };

  // Both sides change between runs. A conflict is left alone, and reported.
  const both_ways = async (...roots: string[]) => {
    await guest.sh(`
      rm -rf a b .unison; mkdir -p a/deep b
      echo one > a/one; echo two > b/two; echo same > a/both
      chmod 750 a/one
      dd if=/dev/urandom of=a/deep/large bs=1M count=3 2>/dev/null
    `);
    const first = await sync(...roots, "-perms", "-1");
    assert.equal(first.code, 0, first.output);
    assert.equal(
      await guest.sh("diff -r a b; stat -c %a b/one; ls b"),
      "750\nboth\ndeep\none\ntwo\n",
    );

    await guest.sh(`
      echo changed >> b/one; rm a/two; echo left > a/both; echo right > b/both
      touch -d '2020-01-01 00:00' a/both
      printf x | dd of=a/deep/large bs=1 seek=1000000 conv=notrunc 2>/dev/null
    `);
    const second = await sync(...roots, "-perms", "-1");
    assert.equal(second.code, 1, second.output);
    assert.match(second.output, /skipped: both/);
    assert.equal(
      await guest.sh("cat a/one a/both b/both; ls b; cmp a/deep/large b/deep/large"),
      "one\nchanged\nleft\nright\nboth\ndeep\none\n",
    );

    const third = await sync(...roots, "-perms", "-1", "-prefer", "newer");
    assert.equal(third.code, 0, third.output);
    assert.equal(await guest.sh("diff -r a b; cat a/both"), "right\n");
  };

  await t.test("on one machine", () => both_ways("/tmp/a", "/tmp/b"));

  // ssh runs the command after the host name in a shell on the other machine.
  await t.test("with a server, over a command like ssh", async () => {
    await guest.sh(`
      cat > /tmp/ssh <<'END'
#!/bin/sh
while [ "$1" != other ]; do shift; done
shift
while [ "\${1#-}" != "$1" ]; do shift; [ "$1" = none ] && shift; done
echo "$*" >> /tmp/ssh.log
exec sh -c "$*"
END
      chmod +x /tmp/ssh
    `);
    await both_ways("/tmp/a", "ssh://other//tmp/b", "-sshcmd", "/tmp/ssh");
    assert.match(await guest.sh("cat /tmp/ssh.log"), /^unison -server /);
  });
});
