// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { Screen } from "../../../../test/guest/screen.ts";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { vim } from "../../index.ts";

test("vim edits files", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, vim(), options);
  /** Runs commands on a file with the given text, and returns what they save. */
  const edit = async (text: string, ...commands: string[]) => {
    await guest.fs.writeTextFile("/tmp/file", text);
    const argv = ["vim", "-es", ...commands.flatMap((command) => ["-c", command]), "file"];
    const { status, stderr } = await guest.run(argv, {
      cwd: "/tmp",
      env: { HOME: "/tmp", TERM: "xterm" },
      stdio: ["null", "pipe", "pipe"],
    });
    assert.equal(status.code, 0, new TextDecoder().decode(stderr));
    return guest.fs.readTextFile("/tmp/file");
  };

  await t.test("has the features it was built for", async () => {
    const version = await guest.text(["vim", "--version"]);
    assert.match(version, /^VIM - Vi IMproved 9\.1 /);
    assert.match(version, /Included patches: 1-2148\n/);
    for (const feature of ["+system()", "+eval", "+syntax", "+multi_byte", "-channel", "-python3"])
      assert.ok(version.includes(feature), feature);
  });

  await t.test("changes text", async () => {
    assert.equal(
      await edit("foo one\nfoo two\nfoo three\n", "%s/foo/bar/g", "2s/$/ EDITED/", "wq"),
      "bar one\nbar two EDITED\nbar three\n",
    );
  });

  await t.test("finds its runtime files", async () => {
    assert.equal(
      await edit(
        "int main(void);\n",
        "runtime defaults.vim",
        "set filetype=c",
        "syntax on",
        "call setline(1, [$VIMRUNTIME, synIDattr(synID(1, 1, 1), 'name')])",
        "wq",
      ),
      "/usr/share/vim/vim91\ncType\n",
    );
    // The help needs its tags.
    assert.equal(
      await edit(
        "\n",
        "help quickfix",
        "let name = expand('%:t')",
        "wincmd p",
        "call setline(1, name)",
        "wqall",
      ),
      "quickfix.txt\n",
    );
  });

  await t.test("runs commands", async () => {
    assert.equal(await edit("first\n", "$r! echo second", "wq"), "first\nsecond\n");
    assert.equal(await edit("lower case\n", "%!tr a-z A-Z", "wq"), "LOWER CASE\n");
    assert.equal(
      await edit("b\na\n", "call setline(1, system('expr 6 \\* 7')[:1])", "wq"),
      "42\na\n",
    );
  });

  await t.test("takes typing on a terminal", async () => {
    await guest.fs.writeTextFile("/tmp/file", "world\n");
    const child = await guest.spawn(["vim", "file"], {
      cwd: "/tmp",
      env: { HOME: "/tmp", TERM: "xterm" },
      terminal: { rows: 24, columns: 80 },
    });
    const screen = new Screen(child);
    await screen.expect(/world/);
    await screen.type("ihello \x1b");
    await screen.expect(/hello/);
    await child.resize({ rows: 30, columns: 100 });
    await screen.type(":!echo from-shell\r");
    await screen.expect(/from-shell\r?\n/);
    await screen.type("\r:wq\r");
    assert.equal((await child.status).code, 0, screen.output);
    await screen.ended;
    assert.equal(await guest.fs.readTextFile("/tmp/file"), "hello world\n");
  });

  await t.test("xxd turns bytes to text and back", async () => {
    await guest.fs.writeFile("/tmp/bytes", new Uint8Array([72, 105, 0, 255]));
    assert.equal(await guest.text(["xxd", "bytes"]), "00000000: 4869 00ff".padEnd(51) + "Hi..\n");
    assert.equal(await guest.sh("xxd bytes | xxd -r | xxd -p"), "486900ff\n");
  });
});
