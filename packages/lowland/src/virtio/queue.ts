// SPDX-License-Identifier: MIT

import { Struct, U16LE, U32LE, U64LE } from "../bytes/index.ts";
import { assert } from "../internal/assert.ts";

export const TransportFeatures = {
  VERSION_1: 1n << 32n,
  RING_PACKED: 1n << 34n,
  INDIRECT_DESC: 1n << 28n,
  EVENT_IDX: 1n << 29n,
} as const;

const DescriptorFlags = {
  NEXT: 1 << 0,
  WRITE: 1 << 1,
  INDIRECT: 1 << 2,
  AVAIL: 1 << 7,
  USED: 1 << 15,
} as const;

class VirtqDescriptor extends Struct({
  addr: U64LE,
  len: U32LE,
  id: U16LE,
  flags: U16LE,
}) {}

interface Descriptor {
  addr: bigint;
  len: number;
  id: number;
  flags: number;
}

/** One buffer of a chain, in place in the guest's memory. */
export interface VirtqueueBuffer {
  /**
   * The guest's own memory. Stop using it once the chain is released, or once
   * the kick or `waitUntil` work holding it settles. The guest can change the
   * bytes at any time, and APIs such as Web Crypto refuse shared memory: copy
   * them with `slice()` first in both cases.
   */
  readonly array: Uint8Array<SharedArrayBuffer>;
  /** Whether the guest driver allows the device to write to this buffer. */
  readonly writable: boolean;
}

/** A request: the buffers the guest gives the device, until it is released. */
export interface VirtqueueChain extends Iterable<VirtqueueBuffer> {
  /**
   * Hands the buffers back, reporting how many bytes the device wrote from the
   * start of the writable ones. Does nothing if the guest has reset the queue.
   */
  release(written: number): void;
}

/** The chains the guest has made available. Iterating takes them. */
export interface Virtqueue extends Iterable<VirtqueueChain> {}

// The flags make a descriptor visible to the other side, so they are written
// with a release store after the rest of it and read with an acquire load
// before the rest of it. Descriptors are 16-byte aligned, so the flags are a
// naturally aligned 16-bit word.
const FLAGS_OFFSET = 14;
const flags_index = (memory: WebAssembly.Memory, descriptor_address: number) => {
  const flags = new Uint16Array(memory.buffer);
  return [flags, (descriptor_address + FLAGS_OFFSET) >>> 1] as const;
};

/** Where a packed virtqueue is in the guest's memory. */
export interface VirtqueueLayout {
  readonly size: number;
  readonly descriptors: number;
  /** Written by the driver, to say when it wants an interrupt. */
  readonly driver_event: number;
  /** Written by the device, to say when it wants a notification. */
  readonly device_event: number;
}

// Each side's event structure is a ring position, with the wrap counter in its
// top bit, then these flags. Both halves are read and written as one word.
const EventFlags = { ENABLE: 0, DISABLE: 1, DESC: 2 } as const;
const WRAP = 1 << 15;

export interface VirtqueueCompletion {
  /** Ring index of the descriptor to write. */
  index: number;
  /** How many descriptors the chain took. */
  count: number;
  id: number;
  written: number;
  flags: number;
}

/** Writes completions into the ring, and tells which ones to interrupt for. */
export class CompletionWriter {
  readonly #memory: WebAssembly.Memory;
  readonly #layout: VirtqueueLayout;
  /** Where the next completion goes once all of those are written. */
  #next = 0;
  #wrap = true;
  /** Descriptors used since the last `take_interrupt()`. */
  #used = 0;

  constructor(memory: WebAssembly.Memory, layout: VirtqueueLayout) {
    this.#memory = memory;
    this.#layout = layout;
  }

  write({ index, count, id, written, flags }: VirtqueueCompletion) {
    const { size, descriptors } = this.#layout;
    const address = descriptors + VirtqDescriptor.size * index;
    const descriptor = VirtqDescriptor.get(new DataView(this.#memory.buffer), address);
    descriptor.id = id;
    descriptor.len = written;
    Atomics.store(...flags_index(this.#memory, address), flags);

    // Chains released together are written last to first, but they leave no gap.
    this.#next += count;
    if (this.#next >= size) {
      this.#next -= size;
      this.#wrap = !this.#wrap;
    }
    this.#used += count;
  }

  /** Whether the driver wants an interrupt for what was written since the last call. */
  take_interrupt(): boolean {
    const { size, driver_event } = this.#layout;
    const used = this.#used;
    this.#used = 0;
    // The driver enables interrupts and then looks for used descriptors, and
    // both sides' accesses are sequentially consistent, so one of the two sees
    // the other's.
    const event = Atomics.load(new Uint32Array(this.#memory.buffer, driver_event, 1), 0);
    const flags = event >>> 16;
    if (flags !== EventFlags.DESC) return flags !== EventFlags.DISABLE;
    const wrap = (event & WRAP) !== 0;
    const position = (event & (WRAP - 1)) - (wrap === this.#wrap ? 0 : size);
    return position < this.#next && position >= this.#next - used;
  }
}

export class PackedVirtqueue implements Virtqueue {
  #memory: WebAssembly.Memory;
  #size: number;
  #desc_addr: number;
  #event: Uint32Array;
  #publish: (completion: VirtqueueCompletion) => void;
  #is_current: () => boolean;
  #avail_wrap = true;
  #used_wrap = true;
  #used_idx = 0;
  #avail_idx = 0;
  #valid = true;

  constructor(
    memory: WebAssembly.Memory,
    { size, descriptors: desc_addr, device_event }: VirtqueueLayout,
    publish: (completion: VirtqueueCompletion) => void,
    is_current: () => boolean = () => true,
  ) {
    assert(size !== 0);
    assert(desc_addr % VirtqDescriptor.size === 0, "packed ring must be 16-byte aligned");
    this.#memory = memory;
    this.#size = size;
    this.#desc_addr = desc_addr;
    this.#event = new Uint32Array(memory.buffer, device_event, 1);
    this.#publish = publish;
    this.#is_current = is_current;
  }

  invalidate() {
    this.#valid = false;
  }

  #descriptor(index: number) {
    const desc = VirtqDescriptor.get(
      new DataView(this.#memory.buffer),
      this.#desc_addr + VirtqDescriptor.size * index,
    );
    return {
      addr: desc.addr,
      len: desc.len,
      id: desc.id,
      flags: desc.flags,
    };
  }

  #indirect_descriptors(address: number, count: number) {
    const descriptors: Descriptor[] = [];
    for (let i = 0; i < count; i++) {
      const desc = VirtqDescriptor.get(
        new DataView(this.#memory.buffer),
        address + VirtqDescriptor.size * i,
      );
      descriptors.push({
        addr: desc.addr,
        len: desc.len,
        id: desc.id,
        flags: desc.flags,
      });
    }
    return descriptors;
  }

  #pop() {
    let i = this.#advance();
    if (i === null) return null;

    let desc = this.#descriptor(i);
    const id = desc.id;
    let skip = 1;
    let chain_desc = [desc];

    if (desc.flags & DescriptorFlags.NEXT) {
      do {
        i = this.#advance();
        if (i === null) throw new Error("no next descriptor is available");
        desc = this.#descriptor(i);
        chain_desc.push(desc);
        skip += 1;
      } while (desc.flags & DescriptorFlags.NEXT);
    } else if (desc.flags & DescriptorFlags.INDIRECT) {
      const count = desc.len / VirtqDescriptor.size;
      // Bounds host allocation for a malformed table. Linux's lists for the
      // devices offered here (block, fs, net, vsock, console) fit in the queue.
      if (!Number.isInteger(count) || count > this.#size) {
        throw new Error("malformed indirect buffer");
      }
      chain_desc = this.#indirect_descriptors(Number(desc.addr), count);
    }

    const buffers = chain_desc.map(({ addr, len, flags }): VirtqueueBuffer => ({
      array: new Uint8Array(this.#memory.buffer as unknown as SharedArrayBuffer, Number(addr), len),
      writable: (flags & DescriptorFlags.WRITE) !== 0,
    }));
    const chain: VirtqueueChain = {
      release: (written) => this.#release(id, skip, written),
      [Symbol.iterator]: () => buffers[Symbol.iterator](),
    };
    // A remote reset can revoke this queue while its descriptors are being
    // read. Never expose a mixture of the old and replacement queue to the
    // device; advancing the stale cursor is harmless because reset replaces it.
    return this.#is_current() ? chain : null;
  }

  get #usable() {
    return this.#valid && this.#is_current();
  }

  // The guest notifies when it adds the descriptor this side last asked for.
  // It asks only once the ring is empty, so what the guest adds while the
  // device is still taking chains costs no notification.
  *[Symbol.iterator]() {
    let empty = false;
    try {
      while (this.#usable) {
        const chain = this.#pop();
        if (chain) {
          empty = false;
          yield chain;
        } else if (empty || !this.#usable) {
          return;
        } else {
          // Look again after asking: the guest may have added a chain before
          // it could see the request.
          empty = true;
          Atomics.store(
            this.#event,
            0,
            (EventFlags.DESC << 16) | (this.#avail_wrap ? WRAP : 0) | this.#avail_idx,
          );
        }
      }
    } finally {
      // The device stopped early, so it has to hear about the next chain.
      if (!empty && this.#usable) Atomics.store(this.#event, 0, EventFlags.ENABLE << 16);
    }
  }

  #advance() {
    const flags = Atomics.load(
      ...flags_index(this.#memory, this.#desc_addr + VirtqDescriptor.size * this.#avail_idx),
    );

    const avail = (flags & DescriptorFlags.AVAIL) !== 0;
    const used = (flags & DescriptorFlags.USED) !== 0;
    if (avail === used || avail !== this.#avail_wrap) return null;

    const index = this.#avail_idx;
    this.#avail_idx += 1;
    if (this.#avail_idx >= this.#size) {
      this.#avail_idx = 0;
      this.#avail_wrap = !this.#avail_wrap;
    }
    return index;
  }

  #batch?: VirtqueueCompletion[];

  // A polling guest can consume a packet as soon as it sees its first used
  // buffer. Reserve slots in order, then publish that buffer last.
  releaseTogether(release: () => void) {
    const batch: VirtqueueCompletion[] = [];
    this.#batch = batch;
    try {
      release();
    } finally {
      this.#batch = undefined;
    }
    for (let i = batch.length - 1; i >= 0; i--) this.#publish(batch[i]!);
  }

  #release(id: number, skip: number, written: number) {
    if (!this.#valid || !this.#is_current()) return;

    const desc = VirtqDescriptor.get(
      new DataView(this.#memory.buffer),
      this.#desc_addr + VirtqDescriptor.size * this.#used_idx,
    );
    const avail = (desc.flags & DescriptorFlags.AVAIL) !== 0;
    const used = (desc.flags & DescriptorFlags.USED) !== 0;
    if (avail === used || avail !== this.#used_wrap) {
      throw new Error("ring full");
    }

    let flags = 0;
    if (this.#used_wrap) flags |= DescriptorFlags.AVAIL | DescriptorFlags.USED;
    if (written > 0) flags |= DescriptorFlags.WRITE;

    const completion: VirtqueueCompletion = {
      index: this.#used_idx,
      count: skip,
      id,
      written,
      flags,
    };

    this.#used_idx += skip;
    if (this.#used_idx >= this.#size) {
      this.#used_idx -= this.#size;
      this.#used_wrap = !this.#used_wrap;
    }

    if (this.#batch) this.#batch.push(completion);
    else this.#publish(completion);
  }
}
