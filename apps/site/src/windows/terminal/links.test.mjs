// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import test from "node:test";
import { link_target } from "./links.ts";

const page = new URL("https://39214.localhost.low.land/");

test("guest addresses open at their public name", () => {
  for (const [link, expected] of [
    ["http://localhost:3000/a?b=c#d", "https://3000.localhost.low.land/a?b=c#d"],
    ["http://127.0.0.1:8080", "https://8080.localhost.low.land/"],
    ["http://0.0.0.0/", "https://80.localhost.low.land/"],
  ])
    assert.equal(link_target(link, page), expected);
});

test("other addresses stay as they are", () => {
  for (const link of ["https://example.com/", "http://localhost.example/", "https://localhost:3000/"])
    assert.equal(link_target(link, page), link);
  for (const host of ["http://localhost:4000/", "http://127.0.0.1:4000/"])
    assert.equal(link_target("http://localhost:3000/", new URL(host)), "http://localhost:3000/");
});
