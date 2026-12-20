// SPDX-License-Identifier: MIT

/*
 * The exec cache: compiled user images, kept per boot of a machine under the
 * key the kernel derives from the executable's identity (struct
 * wasm_exec_key in arch/wasm/kernel/binfmt_wasm.c). A hit skips reading,
 * copying, validating and compiling the file. SpiderMonkey and
 * JavaScriptCore have no cache of their own, and V8's cache needs a live
 * Module and still validates the bytes, so every exec would compile again.
 *
 * The page holds the Modules. Workers find entries in a table in shared
 * memory, which they can read synchronously from inside an exec; a hit
 * hands the entry to the exec successor, which the page sends that one
 * Module. A miss reserves the entry, so concurrent execs of the same file
 * wait for one compile instead of each compiling it.
 */

import { assert } from "./util.ts";

/** Values of enum wasm_exec_cache in asm/wasm_imports.h. */
export const ExecCacheResult = { Miss: 0, Hit: 1, Busy: 2 } as const;
/** compile_cached() flag: the exec could run in place. */
export const EXEC_CACHE_IN_PLACE = 1;

/** Bounds of a machine's exec cache. */
export interface ExecCacheOptions {
  /** Most images kept. Default 64. */
  maxEntries?: number;
  /**
   * Most bytes of executables kept, counted by their file sizes. Default
   * 256 MiB. The memory an engine holds for a compiled image is more than
   * the file: its bytes plus the machine code, which an engine may compile
   * again in a faster tier as the program runs, so the total can come to
   * several times this bound.
   */
  maxBytes?: number;
  /**
   * How long an image stays unused before the cache drops it. Default 5
   * minutes. `Infinity` turns the timeout off, leaving images until eviction
   * or reboot, as does any value over 2^31 - 1 ms (about 24.8 days), the
   * longest a timer can wait.
   */
  idleTimeoutMs?: number;
}

/**
 * An exec that could run in place takes a hit only if compiling and
 * instantiating the image there costs more than starting the successor worker
 * a hit needs and instantiating it there. Both costs are measured as the
 * machine runs, since they differ by engine and image: in V8, compiling
 * BusyBox again is cheaper than a new worker, and compiling Python is not.
 * One in this many such hits compiles in place anyway, to measure the compile
 * again: the first compile of an image can cost more than the ones after it,
 * which engines may serve from their own caches.
 */
const IN_PLACE_SAMPLE_INTERVAL = 8;

/**
 * Smaller images enter the cache only when they run a second time, so that
 * programs that run once do not push out those that run often. Larger ones
 * enter at once: they cost the most to compile again, and are few.
 */
const ADMIT_ON_FIRST_USE_BYTES = 16 * 1024 * 1024;
/** Hashes of the keys of recent first uses, kept in a ring. */
const SEEN_KEYS = 64;

/** The longest delay setTimeout honours; it runs longer ones after about 1 ms. */
const MAX_TIMER_MS = 2 ** 31 - 1;

const KEY_WORDS = 18; // struct wasm_exec_key is 72 bytes
/** The file size in the key, after mnt_id, dev, ino and change_cookie. */
const KEY_SIZE_LOW = 8;
const KEY_SIZE_HIGH = 9;
// Header words.
const LOCK = 0;
const STAT_HITS = 1;
const STAT_MISSES = 2;
const STAT_BUSY = 3;
const STAT_INSERTS = 4;
const STAT_EVICTIONS = 5;
/** How long a successor worker takes to start, in microseconds, averaged. */
const SUCCESSOR_US = 6;
/** The next slot of the ring of SEEN keys to write. */
const SEEN_NEXT = 7;
const SEEN = 8;
const HEADER_WORDS = SEEN + SEEN_KEYS;
// Slot words.
const STATE = 0;
const SEQ = 1;
const PINS = 2;
const HASH = 3;
const SIZE = 4;
const MINIMUM = 5;
const MAXIMUM = 6;
/**
 * What an exec in place of the image last cost, in microseconds: reading,
 * compiling, allocating its memory and instantiating it, as a hit's successor
 * counts its start. The compile that inserted the image has no instantiation
 * to time, so until an exec in place times one the entry counts the compile
 * alone, which leans towards compiling in place, as without a cache.
 */
const COMPILE_US = 7;
/** In-place lookups that hit, counting towards the next sample. */
const IN_PLACE_HITS = 8;
const KEY = 9;
const SLOT_WORDS = KEY + KEY_WORDS;
const EMPTY = 0;
const COMPILING = 1;
const READY = 2;

/** An entry a worker holds: a reservation or a pinned hit. */
export interface ExecCacheRef {
  slot: number;
  seq: number;
}

export interface ExecCacheStats {
  hits: number;
  misses: number;
  /** Lookups that found another exec compiling the same image. */
  busy: number;
  inserts: number;
  evictions: number;
  entries: number;
  bytes: number;
}

function hash_key(key: Int32Array): number {
  let h = 0x811c9dc5 | 0;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key[i]!, 0x01000193);
  return h;
}

function slot_base(slot: number): number {
  return HEADER_WORDS + slot * SLOT_WORDS;
}

/** The shared table, as both the page and the workers use it. */
export class ExecCacheTable {
  readonly words: Int32Array<SharedArrayBuffer>;
  readonly slots: number;

  constructor(buffer: SharedArrayBuffer) {
    this.words = new Int32Array(buffer);
    this.slots = (this.words.length - HEADER_WORDS) / SLOT_WORDS;
  }

  static create(slots: number): ExecCacheTable {
    return new ExecCacheTable(
      new SharedArrayBuffer((HEADER_WORDS + slots * SLOT_WORDS) * Int32Array.BYTES_PER_ELEMENT),
    );
  }

  /** For workers, which may block: hold the lock for a few loads and stores. */
  lock(): void {
    while (Atomics.compareExchange(this.words, LOCK, 0, 1) !== 0) {
      Atomics.wait(this.words, LOCK, 1, 1);
    }
  }

  /** For the page, which must not block. */
  try_lock(): boolean {
    return Atomics.compareExchange(this.words, LOCK, 0, 1) === 0;
  }

  unlock(): void {
    Atomics.store(this.words, LOCK, 0);
    Atomics.notify(this.words, LOCK, 1);
  }

  count(stat: number): void {
    Atomics.add(this.words, stat, 1);
  }

  state(slot: number): number {
    return Atomics.load(this.words, slot_base(slot) + STATE);
  }

  seq(slot: number): number {
    return Atomics.load(this.words, slot_base(slot) + SEQ);
  }

  field(slot: number, field: number): number {
    return Atomics.load(this.words, slot_base(slot) + field);
  }

  matches(slot: number, hash: number, key: Int32Array): boolean {
    const base = slot_base(slot);
    if (this.words[base + HASH] !== hash) return false;
    for (let i = 0; i < KEY_WORDS; i++) {
      if (this.words[base + KEY + i] !== key[i]) return false;
    }
    return true;
  }

  set_state(slot: number, state: number): void {
    const base = slot_base(slot);
    if (state === EMPTY) Atomics.add(this.words, base + SEQ, 1);
    Atomics.store(this.words, base + STATE, state);
  }

  unpin(ref: ExecCacheRef): void {
    Atomics.sub(this.words, slot_base(ref.slot) + PINS, 1);
  }

  stats(): Omit<ExecCacheStats, "entries" | "bytes"> {
    const w = this.words;
    return {
      hits: Atomics.load(w, STAT_HITS),
      misses: Atomics.load(w, STAT_MISSES),
      busy: Atomics.load(w, STAT_BUSY),
      inserts: Atomics.load(w, STAT_INSERTS),
      evictions: Atomics.load(w, STAT_EVICTIONS),
    };
  }
}

/** What compile_cached() found, for the worker that asked. */
export type ExecCacheLookup =
  | {
      result: typeof ExecCacheResult.Miss;
      reservation: ExecCacheRef | null;
      /** A cached image compiled in place, whose compile time to record. */
      sample?: ExecCacheRef;
    }
  | { result: typeof ExecCacheResult.Busy }
  | {
      result: typeof ExecCacheResult.Hit;
      entry: ExecCacheRef;
      minimum_pages: number;
      /** The image's own maximum, before the exec's memory limit. */
      maximum_pages: number;
    };

/**
 * Worker side: looks the key up, pinning a ready entry or reserving a free
 * slot for the compile that follows a miss.
 */
export function exec_cache_lookup(
  table: ExecCacheTable,
  key_bytes: Uint8Array,
  in_place: boolean,
): ExecCacheLookup {
  // The kernel calls only with a whole key.
  if (key_bytes.byteLength !== KEY_WORDS * 4) {
    return { result: ExecCacheResult.Miss, reservation: null };
  }
  const key = new Int32Array(KEY_WORDS);
  new Uint8Array(key.buffer).set(key_bytes);
  const hash = hash_key(key);

  table.lock();
  try {
    let free = -1;
    for (let slot = 0; slot < table.slots; slot++) {
      const state = table.state(slot);
      if (state === EMPTY) {
        if (free < 0) free = slot;
        continue;
      }
      if (!table.matches(slot, hash, key)) continue;
      if (state === COMPILING) {
        table.count(STAT_BUSY);
        return { result: ExecCacheResult.Busy };
      }
      if (in_place) {
        const base = slot_base(slot);
        const cheaper = table.field(slot, COMPILE_US) <= Atomics.load(table.words, SUCCESSOR_US);
        const sample = Atomics.add(table.words, base + IN_PLACE_HITS, 1) % IN_PLACE_SAMPLE_INTERVAL;
        if (cheaper || sample === IN_PLACE_SAMPLE_INTERVAL - 1) {
          table.count(STAT_MISSES);
          return {
            result: ExecCacheResult.Miss,
            reservation: null,
            sample: { slot, seq: table.seq(slot) },
          };
        }
      }
      Atomics.add(table.words, slot_base(slot) + PINS, 1);
      table.count(STAT_HITS);
      return {
        result: ExecCacheResult.Hit,
        entry: { slot, seq: table.seq(slot) },
        minimum_pages: table.field(slot, MINIMUM),
        maximum_pages: table.field(slot, MAXIMUM),
      };
    }
    table.count(STAT_MISSES);
    // A full table compiles without caching; the page frees slots as it
    // evicts entries.
    if (free < 0 || !admit(table, key, hash)) {
      return { result: ExecCacheResult.Miss, reservation: null };
    }
    const base = slot_base(free);
    table.words[base + HASH] = hash;
    table.words[base + IN_PLACE_HITS] = 0;
    table.words.set(key, base + KEY);
    Atomics.store(table.words, base + PINS, 0);
    table.set_state(free, COMPILING);
    return { result: ExecCacheResult.Miss, reservation: { slot: free, seq: table.seq(free) } };
  } finally {
    table.unlock();
  }
}

/** Whether a missed image enters the cache now. Call with the table locked. */
function admit(table: ExecCacheTable, key: Int32Array, hash: number): boolean {
  if (key[KEY_SIZE_HIGH] !== 0 || key[KEY_SIZE_LOW]! >>> 0 >= ADMIT_ON_FIRST_USE_BYTES) {
    return true;
  }
  const words = table.words;
  for (let i = 0; i < SEEN_KEYS; i++) {
    if (words[SEEN + i] === hash) {
      // Each use after the first finds the image cached, or compiling.
      words[SEEN + i] = 0;
      return true;
    }
  }
  // Another key with the same hash only gets in a use early.
  const next = words[SEEN_NEXT]!;
  words[SEEN + next] = hash;
  words[SEEN_NEXT] = (next + 1) % SEEN_KEYS;
  return false;
}

/** Worker side: gives back a reservation whose compile failed. */
export function exec_cache_release(table: ExecCacheTable, reservation: ExecCacheRef): void {
  table.lock();
  try {
    if (
      table.seq(reservation.slot) === reservation.seq &&
      table.state(reservation.slot) === COMPILING
    ) {
      table.set_state(reservation.slot, EMPTY);
    }
  } finally {
    table.unlock();
  }
}

/** Worker side: records what an exec in place of a cached image cost. */
export function exec_cache_note_compile(
  table: ExecCacheTable,
  entry: ExecCacheRef,
  microseconds: number,
): void {
  table.lock();
  try {
    if (table.seq(entry.slot) === entry.seq && table.state(entry.slot) === READY) {
      Atomics.store(table.words, slot_base(entry.slot) + COMPILE_US, microseconds);
    }
  } finally {
    table.unlock();
  }
}

/**
 * Worker side: records how long a successor took from its spawn to its
 * start, in an average that follows changes within a few execs.
 */
export function exec_cache_note_successor(table: ExecCacheTable, microseconds: number): void {
  const previous = Atomics.load(table.words, SUCCESSOR_US);
  const next = previous === 0 ? microseconds : Math.round((previous * 7 + microseconds) / 8);
  Atomics.store(table.words, SUCCESSOR_US, Math.max(1, next));
}

/** A compiled image a worker reports for its reservation. */
export interface ExecCacheInsert {
  reservation: ExecCacheRef;
  module: WebAssembly.Module;
  size: number;
  minimum_pages: number;
  maximum_pages: number;
  /** How long reading and compiling the image took, in microseconds. */
  compile_us: number;
}

/** Page side: the Modules of one boot, and their bounds. */
export class ExecCache {
  readonly table: ExecCacheTable;
  readonly #max_entries: number;
  readonly #max_bytes: number;
  readonly #idle_ms: number;
  readonly #modules = new Map<
    number,
    { module: WebAssembly.Module; size: number; used: number; used_at: number }
  >();
  #bytes = 0;
  #clock = 0;
  #sweep: ReturnType<typeof setTimeout> | undefined;
  // Work that found the table locked by a worker, retried shortly.
  #deferred: (() => boolean)[] = [];
  #retry: ReturnType<typeof setTimeout> | undefined;

  constructor(options: ExecCacheOptions = {}) {
    this.#max_entries = options.maxEntries ?? 64;
    this.#max_bytes = options.maxBytes ?? 256 * 1024 * 1024;
    this.#idle_ms = options.idleTimeoutMs ?? 5 * 60 * 1000;
    assert(
      Number.isInteger(this.#max_entries) && this.#max_entries >= 0,
      "execCache.maxEntries must be a non-negative integer",
    );
    assert(this.#max_bytes >= 0, "execCache.maxBytes must not be negative");
    assert(this.#idle_ms > 0, "execCache.idleTimeoutMs must be positive");
    // Room for every entry plus reservations of concurrent compiles.
    this.table = ExecCacheTable.create(this.#max_entries === 0 ? 0 : this.#max_entries + 16);
  }

  stats(): ExecCacheStats {
    return { ...this.table.stats(), entries: this.#modules.size, bytes: this.#bytes };
  }

  /** Completes a reservation with the image a worker compiled. */
  insert(insert: ExecCacheInsert): void {
    this.#locked(() => {
      const { slot, seq } = insert.reservation;
      if (this.table.seq(slot) !== seq || this.table.state(slot) !== COMPILING) return;
      if (insert.size > this.#max_bytes) {
        this.table.set_state(slot, EMPTY);
        return;
      }
      const base = slot_base(slot);
      const words = this.table.words;
      Atomics.store(words, base + SIZE, insert.size);
      Atomics.store(words, base + MINIMUM, insert.minimum_pages);
      Atomics.store(words, base + MAXIMUM, insert.maximum_pages);
      Atomics.store(words, base + COMPILE_US, insert.compile_us);
      this.#modules.set(slot, {
        module: insert.module,
        size: insert.size,
        used: ++this.#clock,
        used_at: performance.now(),
      });
      this.#bytes += insert.size;
      this.table.count(STAT_INSERTS);
      this.table.set_state(slot, READY);
      this.#evict();
      this.#schedule_sweep();
    });
  }

  /**
   * Takes the Module for an exec successor, which the worker that hit
   * pinned. The pin keeps the entry from eviction until now.
   */
  take(entry: ExecCacheRef): WebAssembly.Module {
    const cached = this.#modules.get(entry.slot);
    assert(cached && this.table.seq(entry.slot) === entry.seq, "exec cache entry missing");
    cached.used = ++this.#clock;
    cached.used_at = performance.now();
    this.table.unpin(entry);
    // Unpinning may let a deferred eviction proceed.
    this.#locked(() => this.#evict());
    return cached.module;
  }

  #evict(): void {
    while (this.#modules.size > this.#max_entries || this.#bytes > this.#max_bytes) {
      let victim: number | undefined;
      let oldest = Infinity;
      for (const [slot, cached] of this.#modules) {
        if (this.table.field(slot, PINS) === 0 && cached.used < oldest) {
          oldest = cached.used;
          victim = slot;
        }
      }
      // Every remaining entry is pinned by an exec about to take it.
      if (victim === undefined) return;
      this.#drop(victim);
    }
  }

  #drop(slot: number): void {
    this.#bytes -= this.#modules.get(slot)!.size;
    this.#modules.delete(slot);
    this.table.count(STAT_EVICTIONS);
    this.table.set_state(slot, EMPTY);
  }

  // Drops the images left unused for the idle timeout, checking again while
  // any remain.
  #schedule_sweep(): void {
    // No timeout. Below it, the delay of half the timeout fits a timer.
    if (this.#idle_ms > MAX_TIMER_MS) return;
    if (this.#sweep !== undefined || this.#modules.size === 0) return;
    this.#sweep = setTimeout(() => {
      this.#sweep = undefined;
      this.#locked(() => {
        const cutoff = performance.now() - this.#idle_ms;
        for (const [slot, cached] of this.#modules) {
          if (cached.used_at <= cutoff && this.table.field(slot, PINS) === 0) this.#drop(slot);
        }
        this.#schedule_sweep();
      });
    }, this.#idle_ms / 2);
    // Node: a cache alone must not keep the process running.
    (this.#sweep as { unref?: () => void }).unref?.();
  }

  #locked(work: () => void): void {
    if (this.#deferred.length === 0 && this.table.try_lock()) {
      try {
        work();
      } finally {
        this.table.unlock();
      }
      return;
    }
    this.#deferred.push(() => {
      if (!this.table.try_lock()) return false;
      try {
        work();
      } finally {
        this.table.unlock();
      }
      return true;
    });
    this.#retry ??= setTimeout(() => this.#drain(), 0);
  }

  #drain(): void {
    this.#retry = undefined;
    while (this.#deferred.length > 0) {
      if (!this.#deferred[0]!()) {
        this.#retry = setTimeout(() => this.#drain(), 0);
        return;
      }
      this.#deferred.shift();
    }
  }

  /** Drops every Module: the boot is over. */
  clear(): void {
    clearTimeout(this.#retry);
    clearTimeout(this.#sweep);
    this.#sweep = undefined;
    this.#deferred = [];
    this.#modules.clear();
    this.#bytes = 0;
  }
}

const stats_of = new WeakMap<object, () => ExecCacheStats>();

/** Registers a machine's cache statistics, for tests. */
export function register_exec_cache_stats(machine: object, stats: () => ExecCacheStats): void {
  stats_of.set(machine, stats);
}

/** The exec cache statistics of the machine's current boot. Not public API. */
export function exec_cache_stats(machine: object): ExecCacheStats | undefined {
  return stats_of.get(machine)?.();
}
