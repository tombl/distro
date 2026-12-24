// SPDX-License-Identifier: MIT

import { onAbort } from "./inet.ts";

const TIMEOUT_MS = 60_000;
const MAX_REASSEMBLIES = 64;
const MAX_FRAGMENTS = 64;

export interface Fragment {
  /** Names the packet this is part of. */
  readonly key: string;
  readonly offset: number;
  readonly more: boolean;
  readonly payload: Uint8Array;
  /** The longest payload that a whole packet may have. */
  readonly limit: number;
}

interface Reassembly {
  readonly signal: AbortSignal;
  readonly fragments: { readonly offset: number; readonly payload: Uint8Array }[];
  readonly timeout: ReturnType<typeof setTimeout>;
  readonly release: () => void;
  total_length?: number;
}

/** Puts fragmented packets back together, for either version of IP. */
export class Reassembler {
  private readonly reassemblies = new Map<string, Reassembly>();

  private discard(key: string) {
    const reassembly = this.reassemblies.get(key);
    if (!reassembly) return;
    clearTimeout(reassembly.timeout);
    reassembly.release();
    this.reassemblies.delete(key);
  }

  /** Takes one fragment from the port that `signal` belongs to, and returns the payload it completes. */
  add(fragment: Fragment, signal: AbortSignal): Uint8Array | undefined {
    const { key } = fragment;
    if (fragment.offset === 0 && !fragment.more) {
      this.discard(key);
      return fragment.payload;
    }
    let reassembly = this.reassemblies.get(key);
    if (reassembly && reassembly.signal !== signal) {
      this.discard(key);
      reassembly = undefined;
    }
    if (!reassembly) {
      if (this.reassemblies.size === MAX_REASSEMBLIES) {
        this.discard(this.reassemblies.keys().next().value!);
      }
      reassembly = {
        signal,
        fragments: [],
        timeout: setTimeout(() => this.discard(key), TIMEOUT_MS),
        release: onAbort(signal, () => this.discard(key)),
      };
      this.reassemblies.set(key, reassembly);
    }

    const end = fragment.offset + fragment.payload.byteLength;
    if (
      end > fragment.limit ||
      (reassembly.total_length !== undefined && end > reassembly.total_length)
    ) {
      this.discard(key);
      return;
    }
    const insertion = reassembly.fragments.findIndex(
      (candidate) => fragment.offset < candidate.offset + candidate.payload.byteLength,
    );
    const next = insertion === -1 ? undefined : reassembly.fragments[insertion];
    const previous =
      insertion === -1
        ? reassembly.fragments.at(-1)
        : insertion === 0
          ? undefined
          : reassembly.fragments[insertion - 1];
    if (
      (previous && fragment.offset < previous.offset + previous.payload.byteLength) ||
      (next && end > next.offset)
    ) {
      const duplicate = reassembly.fragments.find(
        (candidate) =>
          candidate.offset === fragment.offset &&
          candidate.payload.byteLength === fragment.payload.byteLength,
      );
      if (duplicate && duplicate.payload.every((byte, index) => byte === fragment.payload[index])) {
        return;
      }
      // RFC 5722 spirit: overlapping fragments poison the whole datagram.
      this.discard(key);
      return;
    }
    if (reassembly.fragments.length === MAX_FRAGMENTS) {
      this.discard(key);
      return;
    }
    reassembly.fragments.splice(insertion === -1 ? reassembly.fragments.length : insertion, 0, {
      offset: fragment.offset,
      payload: fragment.payload.slice(),
    });

    if (!fragment.more) {
      if (reassembly.total_length !== undefined && reassembly.total_length !== end) {
        this.discard(key);
        return;
      }
      if (reassembly.fragments.some((candidate) => candidate.offset >= end)) {
        this.discard(key);
        return;
      }
      reassembly.total_length = end;
    }
    if (reassembly.total_length === undefined || reassembly.fragments[0]?.offset !== 0) return;
    let length = 0;
    for (const candidate of reassembly.fragments) {
      if (candidate.offset !== length) return;
      length += candidate.payload.byteLength;
    }
    if (length !== reassembly.total_length) return;

    const payload = new Uint8Array(length);
    for (const candidate of reassembly.fragments) payload.set(candidate.payload, candidate.offset);
    this.discard(key);
    return payload;
  }

  close() {
    for (const key of [...this.reassemblies.keys()]) this.discard(key);
  }
}
