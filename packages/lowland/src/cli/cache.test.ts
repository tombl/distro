// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { build_cache } from "./cache.ts";

test("weekly cleanup preserves parallel readers and caller-owned stores", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lowland-cache-"));
  const original = process.env.XDG_CACHE_HOME;
  process.env.XDG_CACHE_HOME = root;
  t.after(async () => {
    if (original === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = original;
    await rm(root, { recursive: true, force: true });
  });
  const week = 7 * 24 * 60 * 60 * 1000;
  const custom = await build_cache(join(root, "custom"), 0);
  const first = await build_cache(undefined, 0);
  const hash = await first.store.put(new Blob(["one"]));
  await custom.store.put(new Blob(["one"]));
  await custom.close();
  const peer = await build_cache(undefined, week - 1);
  await first.close();
  const next = await build_cache(undefined, week);
  assert.equal(await next.store.get(hash), undefined);
  assert.equal(await (await peer.store.get(hash))?.text(), "one");
  await peer.close();
  await next.close();
  const again = await build_cache(undefined, week + 1);
  await again.store.put(new Blob(["two"]));
  await again.close();
  await assert.rejects(stat(first.store.directory), { code: "ENOENT" });
  assert.equal(await (await custom.store.get(hash))?.text(), "one");
});
