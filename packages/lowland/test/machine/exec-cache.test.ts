import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import {
  ExecCache,
  exec_cache_lookup,
  exec_cache_note_compile,
  exec_cache_note_successor,
  exec_cache_release,
  type ExecCacheOptions,
  type ExecCacheRef,
  ExecCacheResult,
} from "../../src/machine/exec-cache.ts";

const module = new WebAssembly.Module(new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]));
const MiB = 1024 * 1024;

/** A struct wasm_exec_key, all `n` but for the file size. */
function key(n: number, size = MiB) {
  const words = new Int32Array(18).fill(n);
  words[8] = size;
  words[9] = 0;
  return new Uint8Array(words.buffer);
}

/** Looks a key up until it gets a reservation: a small image's second use. */
function reserve(cache: ExecCache, k: Uint8Array): ExecCacheRef {
  for (let use = 0; use < 2; use++) {
    const miss = exec_cache_lookup(cache.table, k, false);
    assert.equal(miss.result, ExecCacheResult.Miss);
    if (miss.reservation) return miss.reservation;
  }
  assert.fail("no reservation by the second use");
}

function insert(cache: ExecCache, reservation: ExecCacheRef, compile_us = 1_000, size = MiB) {
  cache.insert({
    reservation,
    module,
    size,
    minimum_pages: 1,
    maximum_pages: 2,
    compile_us,
  });
}

/** A cache holding one image whose compile took `compile_us`. */
function cached(compile_us: number, options?: ExecCacheOptions) {
  const cache = new ExecCache(options);
  insert(cache, reserve(cache, key(1)), compile_us);
  return cache;
}

function lookup(cache: ExecCache, in_place: boolean) {
  const found = exec_cache_lookup(cache.table, key(1), in_place);
  if (found.result === ExecCacheResult.Hit) cache.take(found.entry);
  return found;
}

test("an exec that must start a successor takes a hit", () => {
  const cache = cached(1);
  exec_cache_note_successor(cache.table, 10_000);
  assert.equal(lookup(cache, false).result, ExecCacheResult.Hit);
});

test("an exec in place compiles an image that compiles faster than a successor starts", () => {
  const cache = cached(2_000);
  exec_cache_note_successor(cache.table, 10_000);
  const found = lookup(cache, true);
  assert.equal(found.result, ExecCacheResult.Miss);
  assert.equal(found.result === ExecCacheResult.Miss && found.reservation, null);
  assert.ok(found.result === ExecCacheResult.Miss && found.sample, "it times the compile");
});

test("an exec in place takes a hit when compiling costs more, sampling the compile now and then", () => {
  const cache = cached(50_000);
  exec_cache_note_successor(cache.table, 10_000);
  const results = Array.from({ length: 16 }, () => lookup(cache, true).result);
  const misses = results.filter((result) => result === ExecCacheResult.Miss).length;
  assert.equal(misses, 2, "one sample in every eight");
  assert.equal(results[7], ExecCacheResult.Miss);
});

test("a cheaper compile, once measured, moves an exec in place off the cache", () => {
  const cache = cached(50_000);
  exec_cache_note_successor(cache.table, 10_000);
  let sample;
  for (let i = 0; i < 8 && !sample; i++) {
    const found = lookup(cache, true);
    if (found.result === ExecCacheResult.Miss) sample = found.sample;
  }
  assert.ok(sample);
  // The engine compiled it again faster than the first time.
  exec_cache_note_compile(cache.table, sample, 1_000);
  assert.equal(lookup(cache, true).result, ExecCacheResult.Miss);
  assert.equal(lookup(cache, false).result, ExecCacheResult.Hit);
});

test("before any successor is timed, an exec in place takes a hit", () => {
  const cache = cached(1_000);
  assert.equal(lookup(cache, true).result, ExecCacheResult.Hit);
});

test("a small image enters the cache on its second use, a large one on its first", () => {
  const cache = new ExecCache();
  const first = exec_cache_lookup(cache.table, key(1), false);
  assert.equal(first.result === ExecCacheResult.Miss && first.reservation, null);
  const second = exec_cache_lookup(cache.table, key(1), false);
  assert.ok(second.result === ExecCacheResult.Miss && second.reservation);
  // Another exec of it meanwhile waits for that compile.
  assert.equal(exec_cache_lookup(cache.table, key(1), false).result, ExecCacheResult.Busy);

  const large = exec_cache_lookup(cache.table, key(2, 64 * MiB), false);
  assert.ok(large.result === ExecCacheResult.Miss && large.reservation);
});

test("eviction passes over pinned entries", () => {
  const cache = new ExecCache({ maxEntries: 1 });
  insert(cache, reserve(cache, key(1)));
  const hit = exec_cache_lookup(cache.table, key(1), false);
  assert.ok(hit.result === ExecCacheResult.Hit);
  // A newer entry over the bound, while the older one is pinned for its
  // exec: the newer one goes.
  insert(cache, reserve(cache, key(2)));
  assert.equal(cache.stats().entries, 1);
  assert.equal(cache.stats().evictions, 1);
  assert.equal(cache.take(hit.entry), module);
  assert.equal(exec_cache_lookup(cache.table, key(1), false).result, ExecCacheResult.Hit);
});

test("a reference to an evicted entry is ignored", () => {
  const cache = new ExecCache({ maxEntries: 1 });
  const stale = reserve(cache, key(1));
  insert(cache, stale);
  insert(cache, reserve(cache, key(2)));
  assert.equal(cache.stats().evictions, 1);
  // The evicted slot holds a new reservation now.
  const reused = reserve(cache, key(3));
  assert.equal(reused.slot, stale.slot);
  assert.notEqual(reused.seq, stale.seq);
  exec_cache_release(cache.table, stale);
  exec_cache_note_compile(cache.table, stale, 1);
  insert(cache, stale);
  assert.equal(cache.stats().inserts, 2, "the stale insert went nowhere");
  assert.equal(exec_cache_lookup(cache.table, key(3), false).result, ExecCacheResult.Busy);
  insert(cache, reused);
  assert.equal(exec_cache_lookup(cache.table, key(3), false).result, ExecCacheResult.Hit);
});

test("a full table compiles without a reservation", () => {
  // Every slot reserved by compiles still running.
  const cache = new ExecCache({ maxEntries: 0 });
  assert.equal(cache.table.slots, 0);
  const off = exec_cache_lookup(cache.table, key(1, 64 * MiB), false);
  assert.equal(off.result === ExecCacheResult.Miss && off.reservation, null);

  const small = new ExecCache({ maxEntries: 1 });
  for (let n = 0; n < small.table.slots; n++) reserve(small, key(n + 10, 64 * MiB));
  const full = exec_cache_lookup(small.table, key(1, 64 * MiB), false);
  assert.equal(full.result === ExecCacheResult.Miss && full.reservation, null);
});

test("a failed compile gives its reservation back", () => {
  const cache = new ExecCache();
  const reservation = reserve(cache, key(1));
  assert.equal(exec_cache_lookup(cache.table, key(1), false).result, ExecCacheResult.Busy);
  exec_cache_release(cache.table, reservation);
  // The next exec compiles it, rather than wait on a compile that ended.
  const next = exec_cache_lookup(cache.table, key(1), false);
  assert.equal(next.result, ExecCacheResult.Miss);
});

test("the page defers its work while a worker holds the lock", async () => {
  const cache = new ExecCache();
  const reservation = reserve(cache, key(1));
  cache.table.lock();
  insert(cache, reservation);
  assert.equal(cache.stats().inserts, 0, "the page does not block");
  cache.table.unlock();
  await sleep(10);
  assert.equal(cache.stats().inserts, 1);
  assert.equal(exec_cache_lookup(cache.table, key(1), false).result, ExecCacheResult.Hit);
});

test("an idle timeout beyond the timer range disables the sweep", (t) => {
  const timer = t.mock.method(globalThis, "setTimeout");
  for (const idleTimeoutMs of [Infinity, 2 ** 31]) {
    const cache = cached(1_000, { idleTimeoutMs });
    assert.equal(cache.stats().entries, 1);
    cache.clear();
  }
  assert.equal(timer.mock.callCount(), 0);
});

test("an image left unused for the idle timeout leaves the cache", async () => {
  const cache = cached(1_000, { idleTimeoutMs: 40 });
  insert(cache, reserve(cache, key(2)));
  const pinned = exec_cache_lookup(cache.table, key(2), false);
  assert.equal(pinned.result, ExecCacheResult.Hit);
  await sleep(150);
  assert.equal(cache.stats().entries, 1, "only the pinned image stays");
  assert.equal(exec_cache_lookup(cache.table, key(1), false).result, ExecCacheResult.Miss);
  cache.clear();
});
