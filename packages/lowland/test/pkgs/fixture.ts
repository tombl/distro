// SPDX-License-Identifier: MIT

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestContext } from "node:test";
import { ci_store } from "../../ci/store.ts";
import { diskStore } from "../../src/node/index.ts";

// Finished packages come from the store that `lowland build` uses. Each test
// has a store of its own for the rest, so the steps it adds run every time.
export async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "lowland-pkgs-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const directory = join(dir, "store");
  const fetched = fileURLToPath(diskStore().directory);
  const store = ci_store({ built: directory, fetched, finished: [fetched] });
  return { directory, scratch: join(dir, "scratch"), options: { store, signal: t.signal } };
}
