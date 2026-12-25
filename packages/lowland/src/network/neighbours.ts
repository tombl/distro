// SPDX-License-Identifier: MIT

import type { MacAddress } from "../internal/ethernet.ts";
import { onAbort, type IpAddress, type LinkPeer } from "./inet.ts";

/** Linux's default `mcast_solicit`: three requests, one second apart. */
const ATTEMPTS = 3;
const RETRY_MS = 1_000;
/** Entries are re-resolved after this long, like Linux's reachable time. */
const ENTRY_TTL_MS = 30_000;

interface Entry extends LinkPeer {
  readonly expires: number;
  readonly release: () => void;
}

interface Pending {
  readonly done: PromiseWithResolvers<LinkPeer>;
  timer: ReturnType<typeof setTimeout>;
  attempts: number;
}

export interface NeighboursOptions<A extends IpAddress> {
  /** Asks the link who has `address`. */
  solicit(address: A): void;
  /** The error for an address that nobody claims. */
  unanswered(address: A): Error;
  /** The error once the host has closed. */
  closed(): Error;
}

/**
 * The link addresses of a host's neighbours, whichever protocol finds them.
 * Entries live only while the Ethernet port that answered stays open.
 */
export class Neighbours<A extends IpAddress> {
  private readonly options: NeighboursOptions<A>;
  private readonly entries = new Map<A, Entry>();
  private readonly pending = new Map<A, Pending>();
  private closed = false;

  constructor(options: NeighboursOptions<A>) {
    this.options = options;
  }

  has(address: A) {
    return this.entries.has(address);
  }

  learn(address: A, mac: MacAddress, signal: AbortSignal) {
    if (this.closed || signal.aborted) return;
    this.forget(address);
    const peer: LinkPeer = { mac: [...mac] as unknown as MacAddress, signal };
    const release = onAbort(signal, () => {
      if (this.entries.get(address)?.signal === signal) this.forget(address);
    });
    this.entries.set(address, { ...peer, expires: Date.now() + ENTRY_TTL_MS, release });
    const pending = this.pending.get(address);
    if (pending) {
      clearTimeout(pending.timer);
      this.pending.delete(address);
      pending.done.resolve(peer);
    }
  }

  private forget(address: A) {
    const entry = this.entries.get(address);
    if (!entry) return;
    entry.release();
    this.entries.delete(address);
  }

  /** Resolves `address` to the peer that owns it on the link. */
  resolve(address: A, signal?: AbortSignal): Promise<LinkPeer> {
    if (this.closed) return Promise.reject(this.options.closed());
    if (signal?.aborted) return Promise.reject(signal.reason);
    const entry = this.entries.get(address);
    if (entry && entry.expires > Date.now()) return Promise.resolve(entry);
    let pending = this.pending.get(address);
    if (!pending) {
      const done = Promise.withResolvers<LinkPeer>();
      void done.promise.catch(() => {});
      const started: Pending = { done, timer: undefined!, attempts: 1 };
      const retry = () => {
        if (this.pending.get(address) !== started) return;
        if (started.attempts === ATTEMPTS) {
          this.pending.delete(address);
          done.reject(this.options.unanswered(address));
          return;
        }
        started.attempts++;
        this.options.solicit(address);
        started.timer = setTimeout(retry, RETRY_MS);
      };
      started.timer = setTimeout(retry, RETRY_MS);
      this.pending.set(address, started);
      this.options.solicit(address);
      pending = started;
    }
    const shared = pending;
    if (!signal) return shared.done.promise;
    return new Promise<LinkPeer>((resolve, reject) => {
      const release = onAbort(signal, () => reject(signal.reason));
      shared.done.promise.then(resolve, reject).finally(release);
    });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    for (const address of [...this.entries.keys()]) this.forget(address);
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.done.reject(this.options.closed());
    }
    this.pending.clear();
  }
}
