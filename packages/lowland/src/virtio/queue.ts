// SPDX-License-Identifier: MIT

import { Struct, U16LE, U32LE, U64LE } from "../bytes/index.ts";
import { assert } from "../internal/assert.ts";

export const TransportFeatures = {
  VERSION_1: 1n << 32n,
  RING_PACKED: 1n << 34n,
  INDIRECT_DESC: 1n << 28n,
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

export interface VirtqueueCompletion {
  descriptor_address: number;
  id: number;
  written: number;
  flags: number;
}

export function publish_virtqueue_completion(
  memory: WebAssembly.Memory,
  completion: VirtqueueCompletion,
) {
  const descriptor = VirtqDescriptor.get(
    new DataView(memory.buffer),
    completion.descriptor_address,
  );
  descriptor.id = completion.id;
  descriptor.len = completion.written;
  Atomics.store(...flags_index(memory, completion.descriptor_address), completion.flags);
}

export class PackedVirtqueue implements Virtqueue {
  #memory: WebAssembly.Memory;
  #size: number;
  #desc_addr: number;
  #publish: (completion: VirtqueueCompletion) => void;
  #is_current: () => boolean;
  #avail_wrap = true;
  #used_wrap = true;
  #used_idx = 0;
  #avail_idx = 0;
  #valid = true;

  constructor(
    memory: WebAssembly.Memory,
    size: number,
    desc_addr: number,
    publish: (completion: VirtqueueCompletion) => void,
    is_current: () => boolean = () => true,
  ) {
    assert(size !== 0);
    assert(desc_addr % VirtqDescriptor.size === 0, "packed ring must be 16-byte aligned");
    this.#memory = memory;
    this.#size = size;
    this.#desc_addr = desc_addr;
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

  *[Symbol.iterator]() {
    let chain;
    while (this.#valid && this.#is_current() && (chain = this.#pop())) yield chain;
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
      descriptor_address: this.#desc_addr + VirtqDescriptor.size * this.#used_idx,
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
