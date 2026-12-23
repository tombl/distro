// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import test from "node:test";
import { advice, keep_verdict, place } from "./disk-advice.ts";

const agents = {
  ipad: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.5 Safari/605.1.15",
  iphone:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.5 Mobile/15E148 Safari/604.1",
  firefox: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:152.0) Gecko/20100101 Firefox/152.0",
  chrome:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36",
};

test("only a missing promise is unknown", () => {
  assert.equal(keep_verdict(true), "kept");
  assert.equal(keep_verdict(false), "refused");
  assert.equal(keep_verdict(undefined), "unknown");
});

test("a place is told apart only for its words", () => {
  assert.equal(place(agents.ipad, 5, false), "ios");
  assert.equal(place(agents.ipad, 0, false), "mac-safari");
  assert.equal(place(agents.iphone, 5, false), "ios");
  assert.equal(place(agents.firefox, 0, false), "firefox");
  assert.equal(place(agents.chrome, 0, false), "other");
  assert.equal(place(agents.ipad, 5, true), "app");
});

test("a refusal suggests what the device offers, and an app has nothing left to add", () => {
  assert.match(advice("refused", "ios"), /Add to Home Screen/);
  assert.match(advice("refused", "mac-safari"), /Add to Dock/);
  assert.match(advice("refused", "firefox"), /from the address bar/);
  assert.match(advice("refused", "other", true), /if you add Lowland as an app/);
  assert.doesNotMatch(advice("refused", "app"), /Add to|as an app/);
});

test("every reason to stop has words, and nothing else does", () => {
  for (const verdict of ["full", "blocked", "busy", "occupied", "offline"])
    assert.notEqual(advice(verdict, "other"), "");
  for (const verdict of ["fits", "kept", "unknown"]) assert.equal(advice(verdict, "other"), "");
});
