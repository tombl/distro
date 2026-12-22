// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { gawk } from "../../index.ts";

test("gawk runs programs", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, gawk(), options);
  assert.match(await guest.text(["awk", "--version"]), /^GNU Awk 5\.3\.1/);

  const cases: [name: string, program: string, output: string, input?: string][] = [
    ["formats numbers", 'BEGIN { printf "%d %.2f\\n", 6 * 7, 22 / 7 }', "42 3.14\n"],
    ["splits fields", 'BEGIN { FS = ":" } { print $2, NF }', "b 3\n", "a:b:c\n"],
    [
      "sums by key",
      '{ total[$1] += $2 } END { print total["apple"], total["banana"] }',
      "7 5\n",
      "apple 3\nbanana 5\napple 4\n",
    ],
    ["replaces text", 'BEGIN { s = "foo"; gsub(/o/, "0", s); print toupper(s) }', "F00\n"],
    ["sorts arrays", 'BEGIN { split("c a b", a); asort(a); print a[1] a[2] a[3] }', "abc\n"],
    // Its library's path is compiled in, and so is that of the library's helper.
    ["includes its library", '@include "ord.awk"\nBEGIN { print ord("A") }', "65\n"],
    [
      "reads users",
      '@include "passwd.awk"\nBEGIN { print getpwuid(0) }',
      "root:x:0:0::/:/bin/sh\n",
    ],
    ["reads from a command", 'BEGIN { "echo hello" | getline line; print line }', "hello\n"],
    ["writes to a command", 'BEGIN { print "two\\none" | "sort" }', "one\ntwo\n"],
    ["gets a command's status", 'BEGIN { print system("exit 3") }', "3\n"],
    [
      "talks to a command",
      'BEGIN { c = "sort"; print "b\\na" |& c; close(c, "to"); while (c |& getline l) print l }',
      "a\nb\n",
    ],
    [
      "gives a command a terminal",
      `BEGIN {
        c = "tty; read line; echo reply:$line"
        PROCINFO[c, "pty"] = 1
        c |& getline name
        print "MARKER" |& c
        c |& getline reply
        close(c)
        print name, reply
      }`,
      "/dev/pts/0 reply:MARKER\n",
    ],
  ];
  await guest.fs.mkdir("/etc", { recursive: true });
  await guest.fs.writeTextFile("/etc/passwd", "root:x:0:0::/:/bin/sh\n");
  for (const [name, program, output, input = ""] of cases)
    await t.test(name, async () => {
      await guest.fs.writeTextFile("/tmp/input", input);
      assert.equal(await guest.text(["gawk", program, "input"]), output);
    });

  await t.test("reports a fatal error", async () => {
    const { status, stderr } = await guest.run(["gawk", "BEGIN { print 1 / zero }"]);
    assert.equal(status.code, 2);
    assert.match(new TextDecoder().decode(stderr), /division by zero/);
  });
});
