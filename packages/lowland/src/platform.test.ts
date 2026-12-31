// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { test } from "node:test";
import { is_webkit_before_27_3, platform } from "./platform.ts";

const webkit = "AppleWebKit/605.1.15 (KHTML, like Gecko)";
const chromium = "AppleWebKit/537.36 (KHTML, like Gecko)";

test("finds WebKit older than Safari 27.3 by its user agent", () => {
  for (const [user_agent, expected] of [
    [`${webkit} Version/26.10 Safari/605.1.15`, true],
    [`${webkit} Version/27.2 Safari/605.1.15`, true],
    [`${webkit} Version/27.3 Safari/605.1.15`, false],
    [`${webkit} Version/27.10 Safari/605.1.15`, false],
    [`${webkit} Version/28.0 Safari/605.1.15`, false],
    // Chrome on iOS, and an app's web view.
    [`${webkit} CriOS/145.0.7632.34 Mobile/15E148 Safari/604.1`, true],
    [`${webkit} Mobile/15E148`, true],
    [`${chromium} Chrome/145.0.0.0 Safari/537.36`, false],
    // Android's web view, which names a version too.
    [`${chromium} Version/4.0 Chrome/145.0.0.0 Mobile Safari/537.36`, false],
    ["Mozilla/5.0 (X11; Linux x86_64; rv:147.0) Gecko/20100101 Firefox/147.0", false],
  ] as const) {
    assert.equal(is_webkit_before_27_3(user_agent), expected, user_agent);
  }
});

test("does not limit how long threads sleep in Node", () => {
  assert.equal(platform.sleep_can_hang, false);
});
