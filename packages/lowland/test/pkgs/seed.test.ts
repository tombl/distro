// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { SEEDS, seed_pin } from "../../ci/build.ts";
import manifest from "../../package.json" with { type: "json" };

test("packages download the seeds attached to their own release", async () => {
  for (const name of SEEDS) {
    const { url, hash } = seed_pin(name);
    assert.equal(
      url.href,
      `https://github.com/tombl/distro/releases/download/v${manifest.version}/${name}-seed-${hash.slice(0, 12)}.erofs`,
    );
  }
});
