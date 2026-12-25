// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { Screen } from "../../../../test/guest/screen.ts";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { helix } from "../../index.ts";
import grammar_pins from "../grammars.json" with { type: "json" };

type Grammar = keyof typeof grammar_pins | "tsx";

test("helix edits files", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, helix(), options, { cpus: 2 });
  const env = { HOME: "/tmp", TERM: "xterm-256color", COLORTERM: "truecolor" };
  const open = async (...argv: string[]) => {
    const child = await guest.spawn(["hx", ...argv], {
      cwd: "/tmp",
      env,
      terminal: { rows: 24, columns: 100 },
    });
    const screen = new Screen(child);
    // It asks what the terminal is, and waits two seconds for an answer.
    await screen.expect(/\x1b\[c/);
    await screen.type("\x1b[?62c");
    /** Types text before the cursor. An escape and the next key would arrive as one. */
    const insert = async (text: string) => {
      await screen.type("i");
      await screen.expect(/INS/);
      await screen.type(`${text}\x1b`);
      await screen.expect(/NOR/);
    };
    return { child, screen, insert };
  };

  await t.test("finds its runtime files", async () => {
    assert.equal(await guest.text(["hx", "--version"]), "helix 25.07.1\n");
    const { stdout, status } = await guest.run(["hx", "--health"], {
      cwd: "/tmp",
      env,
      stdio: ["null", "pipe", "pipe"],
    });
    assert.equal(status.code, 0);
    const health = new TextDecoder().decode(stdout);
    assert.match(health, /^Runtime directories: .*\/usr\/share\/helix\/runtime/m);
    assert.doesNotMatch(health, /\/usr\/share\/helix\/runtime\n.*does not exist: \/usr\/share/);
    assert.match(health, /^rust .*✓ +✓ +✓/m);
  });

  await t.test("edits, runs commands and saves", async () => {
    await guest.fs.writeTextFile("/tmp/file", "world\nlower\nb\na\n");
    const { child, screen, insert } = await open("file");
    await screen.expect(/lower/);
    await insert("hello ");
    // Selects the second line, and replaces it with what the command prints.
    await screen.type("2ggx|tr a-z A-Z\r");
    await screen.expect(/LOWER/);
    // Puts a cursor on each of the last lines.
    await screen.type("jghC");
    await insert("- ");
    await child.resize({ rows: 30, columns: 90 });
    await screen.type(":sh echo $((6 * 7))nd\r");
    await screen.expect(/42nd/);
    await screen.type(":wq\r");
    assert.equal((await child.status).code, 0, screen.output);
    await screen.ended;
    assert.equal(await guest.fs.readTextFile("/tmp/file"), "hello world\nLOWER\n- b\n- a\n");
  });

  await t.test("highlights each language it has a grammar for", async () => {
    // Text on a line, and a word there that has a color of its own.
    const samples: Record<Grammar, [name: string, text: string, word: string]> = {
      bash: ["a.sh", "export A=b", "export"],
      c: ["a.c", "return a;", "return"],
      cpp: ["a.cpp", "namespace a {}", "namespace"],
      css: ["a.css", "@media a {}", "@media"],
      diff: ["a.diff", "+added", "+added"],
      go: ["a.go", "package main", "package"],
      html: ["a.html", "<title>a</title>", "title"],
      javascript: ["a.js", "const a = b;", "const"],
      json: ["a.json", "[true, null]", "null"],
      lua: ["a.lua", "local a = b", "local"],
      make: ["Makefile", "include a.mk", "include"],
      markdown: ["a.md", "a `code` text", "code"],
      python: ["a.py", "import a", "import"],
      rust: ["a.rs", "fn main() {}", "fn"],
      toml: ["a.toml", "a = true", "true"],
      tsx: ["a.tsx", "const a = b;", "const"],
      typescript: ["a.ts", "const a = b;", "const"],
      yaml: ["a.yaml", "a: true", "true"],
    };
    // The default theme's color for text without one, and any other.
    const plain = "\\x1b\\[38;2;164;160;232;[\\d;]+m";
    const colored = "\\x1b\\[38;2;(?!164;160;232;)[\\d;]+m(\\x1b\\[[\\d;]+m)*";
    const show = async (name: string, text: string, pattern: string) => {
      // The cursor has a color too, so it is on an empty line.
      await guest.fs.writeTextFile(`/tmp/${name}`, `\n${text}\n`);
      const { child, screen } = await open(name);
      await screen.expect(new RegExp(pattern));
      await screen.type(":q\r");
      assert.equal((await child.status).code, 0, screen.output);
      await screen.ended;
    };
    await show("a.txt", "return a;", `${plain}return`);
    for (const [name, text, word] of Object.values(samples))
      await show(name, text, colored + word.replace("+", "\\+"));
  });

  await t.test("searches the files in a directory", async () => {
    await guest.sh("mkdir -p tree/deep && echo 'the needle' > tree/deep/found.txt");
    const { child, screen, insert } = await open("-w", "/tmp/tree");
    await screen.expect(/scratch/);
    await screen.type(" /needle");
    await screen.expect(/found\.txt/);
    await screen.type("\r");
    await screen.expect(/the/);
    await screen.type("gh");
    await insert("> ");
    await screen.type(":wq\r");
    assert.equal((await child.status).code, 0, screen.output);
    await screen.ended;
    assert.equal(await guest.fs.readTextFile("/tmp/tree/deep/found.txt"), "> the needle\n");
  });
});
