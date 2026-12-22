// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { stripVTControlCharacters } from "node:util";
import test from "node:test";
import { exec, tree, union, type Artifact } from "../src/build/index.ts";
import { progress } from "../src/cli/progress.ts";

function command(label: string, root = tree({})) {
  return exec({ label, root, argv: ["make", label] });
}

function capture(tty: boolean, verbose = false) {
  const a = command("alpha");
  const b = command("beta");
  const app = command("app", union(a, b));
  let data = "";
  const p = progress({ verbose }, app, {
    isTTY: tty,
    rows: 18,
    columns: 72,
    write(chunk) {
      data += chunk;
    },
  });
  const step = (artifact: Artifact, key: string) => {
    const source = artifact.source;
    assert.equal(source.kind, "exec");
    p.onStep(source, key);
    const event = { key, label: source.label };
    return {
      start: () => p.onProgress({ ...event, type: "start" }),
      log: (chunk: Uint8Array) => p.onProgress({ ...event, type: "log", chunk }),
      done: (cached = false) => p.onProgress({ ...event, type: "done", cached, ms: 1200 }),
    };
  };
  return {
    a: step(a, "a"),
    b: step(b, "b"),
    app: step(app, "c"),
    read() {
      const text = data;
      data = "";
      return text;
    },
    ...p,
  };
}

test("plain output keeps parallel lines intact, including split text and a final partial line", () => {
  const p = capture(false);
  p.a.start();
  p.b.start();
  const bytes = Buffer.from("café\n");
  p.a.log(bytes.subarray(0, 4));
  p.b.log(Buffer.from("hello\nworld\nlast"));
  p.a.log(bytes.subarray(4));
  p.a.done();
  p.b.done();
  p.app.done(true);
  p.close();
  assert.equal(
    p.read(),
    [
      "[alpha] building",
      "[beta] building",
      "[beta] hello",
      "[beta] world",
      "[alpha] café",
      "[alpha] built in 1.2s",
      "[beta] last",
      "[beta] built in 1.2s",
      "[app] cached",
      "",
    ].join("\n"),
  );
});

test("verbose adds command lines and keys once, leaves normal output intact", () => {
  const p = capture(false, true);
  p.a.start();
  p.a.log(Buffer.from("ok\n"));
  p.a.done();
  p.close();
  assert.equal(
    p.read(),
    "[alpha] key a\n[alpha] $ make alpha\n[alpha] building\n[alpha] ok\n[alpha] built in 1.2s\n",
  );
});

test("terminal keeps logs above a bounded dependency display and suspends for the shell", (t) => {
  const term = process.env.TERM;
  process.env.TERM = "xterm";
  t.after(() => {
    if (term === undefined) delete process.env.TERM;
    else process.env.TERM = term;
  });
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const p = capture(true);
  t.after(() => p.close(false));
  p.a.start();
  p.b.start();
  assert.equal(p.read(), "");
  now = 1200;
  p.suspend()();
  const display = stripVTControlCharacters(p.read());
  assert.match(display, /alpha +1s  → app/);
  assert.match(display, /beta +1s  → app/);
  assert.match(display, /2 running · 1 waiting/);
  p.b.log(Buffer.from("line 1\nline 2\nline 3\n\x1b[2Jline 4\n"));
  p.b.done();
  const lines = p.read();
  assert.doesNotMatch(lines, /\x1b\[2J/);
  assert.match(
    stripVTControlCharacters(lines),
    /beta +│ line 1\nbeta +│ line 2\nbeta +│ line 3\nbeta +│ line 4/,
  );
  assert.match(stripVTControlCharacters(lines), /alpha +1s  → app\n/);
  const resume = p.suspend();
  assert.match(p.read(), /\x1b\[\d+A\r\x1b\[J$/);
  resume();
  assert.match(stripVTControlCharacters(p.read()), /1\/3 done · 1 running · 1 waiting/);
  p.a.done();
  p.app.done(true);
  p.close();
  const final = stripVTControlCharacters(p.read());
  assert.match(final, /2 built · 1 cached · 1.2s/);
  assert.doesNotMatch(final, /built in/);
});
