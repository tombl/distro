// SPDX-License-Identifier: MIT

import { finishes_before } from "../abort.ts";
import { closures } from "./closure.ts";
import { limiter } from "./limiter.ts";
import { platform } from "./platform.ts";
import { type Store, damaged } from "./store.ts";
import { type Hash, MissingObject } from "./tree.ts";

/** How many objects to send to a store at once. */
const UPLOADS = 16;

interface Target {
  readonly store: Store;
  readonly slots: ReturnType<typeof limiter>;
  /** What this process has sent, or is sending, so that builds side by side send it once. */
  readonly sent: Map<string, { copy: Promise<void>; signal: AbortSignal }>;
}

const targets = new WeakMap<Store, Target>();

function target_of(store: Store): Target {
  let target = targets.get(store);
  if (!target) targets.set(store, (target = { store, slots: limiter(UPLOADS), sent: new Map() }));
  return target;
}

async function once(
  { sent }: Target,
  what: string,
  signal: AbortSignal,
  send: () => Promise<void>,
) {
  for (;;) {
    signal.throwIfAborted();
    let current = sent.get(what);
    if (!current) {
      const copy = send();
      sent.set(what, (current = { copy, signal }));
      copy.catch(() => sent.delete(what));
    }
    try {
      return await current.copy;
    } catch (error) {
      // If only the build that started it was cancelled, start again.
      if (!current.signal.aborted) throw error;
    }
  }
}

/**
 * Copies what a build uses from `store` to others, while it goes on. The first
 * copy that fails aborts `failure`. A build that fails for another reason still
 * finishes its copies.
 */
export function pusher(
  store: Store,
  stores: readonly Store[],
  failure: AbortController,
  cancelled?: AbortSignal,
) {
  for (const { writable } of stores)
    if (!writable) throw new TypeError("build() can't push to a read-only store");
  const stop = new AbortController();
  const signal = cancelled ? AbortSignal.any([cancelled, stop.signal]) : stop.signal;
  const copies: Promise<void>[] = [];
  const needed_by = closures((hash) => store.get(hash, signal));

  const object = (target: Target, hash: Hash) =>
    once(target, hash, signal, () =>
      target.slots(async () => {
        signal.throwIfAborted();
        const blob = await store.get(hash, signal);
        if (!blob) throw new MissingObject(`the store has no object ${hash}`);
        try {
          await target.store.put(blob, hash);
        } catch (error) {
          if ((await platform.sha256_blob(blob)) === hash) throw error;
          throw await damaged(store, [hash], `the object ${hash} is damaged`);
        }
      }),
    );

  const each = (copy: (target: Target) => Promise<void>) => {
    for (const store of stores) {
      const copied = copy(target_of(store));
      copied.catch((error) => {
        stop.abort(error);
        failure.abort(error);
      });
      copies.push(copied);
    }
  };

  return {
    /** Copies one object, such as a downloaded source. */
    object: (hash: Hash) => each((target) => object(target, hash)),
    /**
     * Copies a result with every object it needs, and its ref last, so that
     * whoever finds the ref finds the rest. One that was just made replaces what
     * the other store has, which may have lost some of it.
     */
    result: (key: Hash, record: Hash, made: boolean) =>
      each(async (target) => {
        if (!made && (await target.slots(() => target.store.getRef(key, signal)))) return;
        await once(target, `${key} ${record}`, signal, async () => {
          await Promise.all([...(await needed_by(record))].map((hash) => object(target, hash)));
          signal.throwIfAborted();
          await target.store.putRef(key, record);
        });
      }),
    /** Waits for the copies, unless one fails or the build is cancelled. */
    async finish() {
      await finishes_before(signal, Promise.allSettled(copies));
    },
  };
}
