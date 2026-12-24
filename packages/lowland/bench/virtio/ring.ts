// The guest half of a packed virtqueue, just enough of it to drive a device
// without a kernel. It reuses fixed buffers and allocates nothing per request,
// so that what a benchmark measures is the device side.

import type { VirtqueueLayout } from "../../src/virtio/queue.ts";

const NEXT = 1 << 0;
const WRITE = 1 << 1;
const INDIRECT = 1 << 2;
const AVAIL = 1 << 7;
const USED = 1 << 15;
const DESCRIPTOR = 16;

export interface Segment {
  address: number;
  length: number;
  writable: boolean;
}

/** Hands out memory for rings and buffers, 64-byte aligned. */
export class Arena {
  readonly memory: WebAssembly.Memory;
  #next = 65536;

  constructor(megabytes = 64) {
    const pages = megabytes * 16;
    this.memory = new WebAssembly.Memory({ initial: pages, maximum: pages, shared: true });
  }

  alloc(length: number) {
    const address = this.#next;
    this.#next = (address + length + 63) & ~63;
    if (this.#next > this.memory.buffer.byteLength) throw new Error("bench arena is full");
    return address;
  }
}

export class DriverRing {
  readonly size: number;
  readonly address: number;
  /** The driver's event structure stays zero: it wants every interrupt. */
  readonly layout: VirtqueueLayout;
  readonly #u16: Uint16Array;
  readonly #u32: Uint32Array;
  readonly #tables: number[] = [];
  /** Descriptors used by each outstanding buffer ID. */
  readonly #skip: Uint16Array;
  readonly #free: number[] = [];
  #avail = 0;
  #avail_wrap = true;
  #used = 0;
  #used_wrap = true;
  /** Descriptors the device may still be given. */
  room: number;
  /** Bytes the device reported writing, over every reaped chain. */
  written = 0;

  constructor(arena: Arena, size = 256, table_length = 130) {
    this.size = size;
    this.room = size;
    this.#u16 = new Uint16Array(arena.memory.buffer);
    this.#u32 = new Uint32Array(arena.memory.buffer);
    this.#skip = new Uint16Array(size);
    this.address = arena.alloc(size * DESCRIPTOR);
    this.layout = {
      size,
      descriptors: this.address,
      driver_event: arena.alloc(4),
      device_event: arena.alloc(4),
    };
    for (let id = 0; id < size; id++) {
      this.#tables.push(arena.alloc(table_length * DESCRIPTOR));
      this.#free.push(id);
    }
  }

  #write(at: number, address: number, length: number, id: number) {
    this.#u32[at >>> 2] = address;
    this.#u32[(at >>> 2) + 1] = 0;
    this.#u32[(at >>> 2) + 2] = length;
    this.#u16[(at >>> 1) + 6] = id;
  }

  /** Queues a chain, as an indirect table when it has several segments, like Linux. */
  submit(segments: readonly Segment[], indirect = segments.length > 1) {
    const id = this.#free.pop()!;
    if (indirect) {
      const table = this.#tables[id]!;
      for (let i = 0; i < segments.length; i++) {
        const { address, length, writable } = segments[i]!;
        this.#write(table + i * DESCRIPTOR, address, length, 0);
        this.#u16[((table + i * DESCRIPTOR) >>> 1) + 7] = writable ? WRITE : 0;
      }
      this.#skip[id] = 1;
      const at = this.address + this.#avail * DESCRIPTOR;
      this.#write(at, table, segments.length * DESCRIPTOR, id);
      Atomics.store(this.#u16, (at >>> 1) + 7, this.#advance() | INDIRECT);
      return;
    }
    // The first descriptor's flags publish the chain, so they go last.
    this.#skip[id] = segments.length;
    let first = 0;
    let first_flags = 0;
    for (let i = 0; i < segments.length; i++) {
      const { address, length, writable } = segments[i]!;
      const at = this.address + this.#avail * DESCRIPTOR;
      this.#write(at, address, length, id);
      const flags = this.#advance() | (writable ? WRITE : 0) | (i + 1 < segments.length ? NEXT : 0);
      if (i === 0) [first, first_flags] = [(at >>> 1) + 7, flags];
      else this.#u16[(at >>> 1) + 7] = flags;
    }
    Atomics.store(this.#u16, first, first_flags);
  }

  #advance() {
    const flags = this.#avail_wrap ? AVAIL : USED;
    this.room--;
    if (++this.#avail === this.size) {
      this.#avail = 0;
      this.#avail_wrap = !this.#avail_wrap;
    }
    return flags;
  }

  /** Takes back every completed chain, returning how many there were. */
  reap() {
    let reaped = 0;
    for (;;) {
      const at = this.address + this.#used * DESCRIPTOR;
      const flags = Atomics.load(this.#u16, (at >>> 1) + 7);
      const avail = (flags & AVAIL) !== 0;
      const used = (flags & USED) !== 0;
      if (avail !== used || used !== this.#used_wrap) return reaped;
      const id = this.#u16[(at >>> 1) + 6]!;
      this.written += this.#u32[(at >>> 2) + 2]!;
      const skip = this.#skip[id]!;
      this.#free.push(id);
      this.room += skip;
      this.#used += skip;
      if (this.#used >= this.size) {
        this.#used -= this.size;
        this.#used_wrap = !this.#used_wrap;
      }
      reaped++;
    }
  }

  /** Completes queued chains with no device at all: the cost of this driver. */
  complete_all(count: number) {
    for (let i = 0; i < count; i++) {
      const at = this.address + ((this.#used + i) % this.size) * DESCRIPTOR;
      const wrapped = this.#used + i >= this.size;
      Atomics.store(this.#u16, (at >>> 1) + 7, this.#used_wrap !== wrapped ? AVAIL | USED : 0);
    }
  }
}
