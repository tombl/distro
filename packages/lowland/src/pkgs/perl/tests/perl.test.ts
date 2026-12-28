// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { host, merge, tree } from "../../../build/index.ts";
import { perl } from "../../index.ts";

async function run(t: test.TestContext, script: string) {
  const { options } = await fixture(t);
  const root = merge(perl(), tree({ "/test.pl": host(new URL(`./${script}`, import.meta.url)) }));
  const guest = await boot(t, root, options);
  const lines = (await guest.text(["perl", "/test.pl"])).trimEnd().split("\n");
  for (const line of lines) t.diagnostic(line);
  assert.deepEqual(
    lines.filter((line) => !line.startsWith("ok ")),
    ["done"],
  );
}

test("perl starts processes every way it can", (t) => run(t, "process.pl"));
test("perl's language and bundled modules work", (t) => run(t, "modules.pl"));
