// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { lib } from "../../src/pkgs/index.ts";
import { VERSION } from "../../src/version.ts";

test("packages download the seed attached to their own release", async () => {
  const manifest = await readFile(new URL("../../package.json", import.meta.url), "utf8");
  assert.equal(VERSION, JSON.parse(manifest).version);
  const image = lib.seed.source;
  assert.equal(image.kind, "image");
  const seed = image.image.source;
  assert.equal(seed.kind, "fetch");
  assert.equal(
    seed.url.href,
    `https://github.com/tombl/distro/releases/download/v${VERSION}/build-seed-${seed.hash.slice(0, 12)}.erofs`,
  );
});
