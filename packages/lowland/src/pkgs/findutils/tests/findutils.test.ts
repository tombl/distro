// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { findutils } from "../../index.ts";

test("find, xargs and locate", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, findutils(), options);
  assert.match(await guest.text(["find", "--version"]), /^find \(GNU findutils\) 4\.10\.0\n/);
  await guest.sh(`mkdir -p tree/a/b tree/c tree/d
echo hello >tree/a/one.txt
echo world >tree/a/b/two.txt
echo '#!/bin/sh' >tree/c/script.sh`);

  const cases: [name: string, script: string, output: string][] = [
    ["finds by name", "find tree -name '*.txt' | sort", "tree/a/b/two.txt\ntree/a/one.txt\n"],
    ["finds directories", "find tree -type d | sort", "tree\ntree/a\ntree/a/b\ntree/c\ntree/d\n"],
    ["finds by depth", "find tree -mindepth 3 -type f", "tree/a/b/two.txt\n"],
    // GNU extensions.
    ["prints what it's told", "find tree -empty -printf '%y %f\\n'", "d d\n"],
    ["runs one command for each file", "find tree -type f -exec echo ran \\; | wc -l", "3\n"],
    ["runs one command for all files", "find tree -type f -exec echo ran {} + | wc -l", "1\n"],
    [
      "runs commands beside the file",
      "find tree -name one.txt -execdir cat one.txt \\;",
      "hello\n",
    ],
    [
      "takes a command that can't start as false",
      "find tree -type f -exec no-such-command {} \\; -print 2>/dev/null || true",
      "",
    ],
    ["xargs passes on names", "find tree -name '*.txt' | sort | xargs cat", "world\nhello\n"],
    [
      "xargs runs a command for each",
      "printf 'x\\ny\\n' | xargs -n1 echo item",
      "item x\nitem y\n",
    ],
    ["xargs substitutes", "printf 'x\\ny\\n' | xargs -I{} echo '<{}>'", "<x>\n<y>\n"],
    [
      "xargs runs four at once",
      "seq 8 | xargs -P4 -n1 sh -c 'echo $0' | sort",
      "1\n2\n3\n4\n5\n6\n7\n8\n",
    ],
    [
      "xargs numbers its processes",
      "echo x | xargs --process-slot-var=SLOT sh -c 'echo $SLOT'",
      "0\n",
    ],
    ["xargs leaves its commands no input", "echo x | xargs sh -c cat", ""],
    [
      "xargs says a command is missing",
      "echo x | xargs no-such-command 2>/dev/null || echo $?",
      "127\n",
    ],
    // These only work if updatedb finds its helpers and both agree on a database.
    [
      "locate",
      "mkdir -p /var; updatedb --localpaths=/tmp/tree; locate one.txt",
      "/tmp/tree/a/one.txt\n",
    ],
  ];
  for (const [name, script, output] of cases)
    await t.test(name, async () => assert.equal(await guest.sh(script), output));
});
