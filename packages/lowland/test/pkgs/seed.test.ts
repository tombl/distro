// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { SEEDS, seed_pin } from "../../ci/build.ts";
import { VERSION } from "../../src/version.ts";

test("packages download the seeds attached to their own release", async () => {
  const manifest = await readFile(new URL("../../package.json", import.meta.url), "utf8");
  assert.equal(VERSION, JSON.parse(manifest).version);
  for (const name of SEEDS) {
    const { url, hash } = seed_pin(name);
    assert.equal(
      url.href,
      `https://github.com/tombl/distro/releases/download/v${VERSION}/${name}-seed-${hash.slice(0, 12)}.erofs`,
    );
  }
});
