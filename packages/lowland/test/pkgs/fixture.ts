// SPDX-License-Identifier: MIT

import { openAsBlob } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import type { TestContext } from "node:test";
import { diskStore } from "../../src/node/index.ts";

// Pass local copies of the seed and source archives in LOWLAND_BUILD_INPUTS,
// separated like PATH. Their bytes still have to match the recipe pins.
export async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "lowland-pkgs-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const inputs = process.env.LOWLAND_BUILD_INPUTS?.split(delimiter).filter(Boolean) ?? [];
  const directory = join(dir, "store");
  const store = diskStore(directory);
  for (const path of inputs) await store.put(await openAsBlob(path));
  return {
    directory,
    scratch: join(dir, "scratch"),
    options: { store, offline: inputs.length > 0, signal: t.signal },
  };
}
