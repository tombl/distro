// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { closing } from "../../src/internal/disposal.ts";

test("closing() closes after the body and fails as `await using` does", async () => {
  const run = async (body_error?: Error, close_error?: Error) => {
    const events: string[] = [];
    const resource = {
      close: async () => {
        events.push("close");
        if (close_error) throw close_error;
      },
    };
    const result = await closing(resource, async () => {
      events.push("body");
      if (body_error) throw body_error;
      return "result";
    }).catch((error: unknown) => error);
    assert.deepEqual(events, ["body", "close"]);
    return result;
  };
  const [body, close] = [new Error("body"), new Error("close")];
  assert.equal(await run(), "result");
  assert.equal(await run(body), body);
  assert.equal(await run(undefined, close), close);
  const both = (await run(body, close)) as SuppressedError;
  assert.equal(both.name, "SuppressedError");
  assert.equal(both.error, close);
  assert.equal(both.suppressed, body);
});

test("the package does without the global symbols and TypeScript's `using`", () => {
  const source = join(import.meta.dirname, "../../src");
  for (const path of globSync("**/*.ts", { cwd: source, exclude: ["pkgs/*/tests/**"] })) {
    if (path === join("internal", "disposal.ts")) continue;
    const code = readFileSync(join(source, path), "utf8").replaceAll(/^\s*(\/\/|\/?\*).*$/gm, "");
    assert.doesNotMatch(code, /\bSymbol\.(asyncDispose|dispose)\b|^\s*(await )?using \w/m, path);
  }
});
