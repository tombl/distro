// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { test } from "node:test";
import { is_webkit, webkit_lacks_memory_fix } from "../../src/machine/platform.ts";

const safari = (version: string) =>
  `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) ${version}Safari/605.1.15`;

test("only WebKit older than Safari 27.3 lacks the shared memory fix", () => {
  for (const [version, lacks] of [
    ["18.4", true],
    ["26.10", true],
    ["27", true],
    ["27.2", true],
    ["27.2.9", true],
    ["27.3", false],
    ["27.3.1", false],
    ["27.10", false],
    ["28.0", false],
  ] as const) {
    assert.equal(webkit_lacks_memory_fix(safari(`Version/${version} `)), lacks, version);
  }
  // An app's web view, and Chrome on iOS, which is WebKit.
  assert.equal(webkit_lacks_memory_fix(safari("")), true);
  assert.equal(webkit_lacks_memory_fix(safari("CriOS/145.0.7632.34 Mobile/15E148 ")), true);
});

test("every WebKit finishes its collections before it sleeps", () => {
  // Newer releases too: they have the shared memory fix, but not one for this.
  for (const version of ["Version/27.2 ", "Version/28.0 ", "CriOS/145.0.7632.34 Mobile/15E148 "]) {
    assert.equal(is_webkit(safari(version)), true, version);
  }
});

test("other engines do not have the WebKit bug", () => {
  const like_webkit = "AppleWebKit/537.36 (KHTML, like Gecko)";
  for (const user_agent of [
    `Mozilla/5.0 (X11; Linux x86_64) ${like_webkit} Chrome/145.0.0.0 Safari/537.36`,
    `Mozilla/5.0 (X11; Linux x86_64) ${like_webkit} Chromium/145.0.0.0 Safari/537.36`,
    // Android's web view, which has a Version too.
    `Mozilla/5.0 (Linux; Android 16; wv) ${like_webkit} Version/4.0 Chrome/145.0.0.0 Mobile Safari/537.36`,
    "Mozilla/5.0 (X11; Linux x86_64; rv:147.0) Gecko/20100101 Firefox/147.0",
    "",
  ]) {
    assert.equal(webkit_lacks_memory_fix(user_agent), false, user_agent);
    assert.equal(is_webkit(user_agent), false, user_agent);
  }
});
