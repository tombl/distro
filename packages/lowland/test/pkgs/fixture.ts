// SPDX-License-Identifier: MIT

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { overlayStore } from "../../src/build/index.ts";
import { diskStore } from "../../src/node/index.ts";
import { finished_builds } from "../artifact.ts";

// Finished packages come from where `lowland build` finds them. Each test has
// a store of its own for the rest, so the steps it adds run every time.
export async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "lowland-pkgs-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const directory = join(dir, "store");
  const store = overlayStore(diskStore(directory), finished_builds);
  return { directory, scratch: join(dir, "scratch"), options: { store, signal: t.signal } };
}
