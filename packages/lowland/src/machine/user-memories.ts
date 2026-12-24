// SPDX-License-Identifier: MIT

import { allocate } from "./instances.ts";
import { platform } from "./platform.ts";

/** A view of memory up to end, or as much of it as there is. */
function bytes(memory: WebAssembly.Memory, end: number): Uint8Array {
  // V8 can keep the length from before another worker grew the memory.
  if (memory.buffer.byteLength < end) memory.grow(0);
  return new Uint8Array(memory.buffer);
}

/**
 * The user memory of every process, which the page holds so that it can copy
 * between one and kernel memory for another process: see remote_vm.c in the
 * kernel, which hands out the handles and orders the calls.
 */
export class UserMemories {
  readonly #memories = new Map<number, PromiseWithResolvers<WebAssembly.Memory>>();
  #dropped = 0;

  // A memory's messages come from several workers, whose order the platform
  // does not promise, so the others wait for the one that brings the memory.
  #get(handle: number) {
    let memory = this.#memories.get(handle);
    if (!memory) this.#memories.set(handle, (memory = Promise.withResolvers()));
    return memory;
  }

  share(handle: number, memory: WebAssembly.Memory): void {
    this.#get(handle).resolve(memory);
  }

  async drop(handle: number): Promise<void> {
    await this.#get(handle).promise;
    this.#memories.delete(handle);
    // Unlike a worker's end, this frees nothing until the page collects. An
    // idle page may never do so, while WebKit and Chromium refuse new memories
    // once dead ones hold all the address space.
    if (++this.#dropped < platform.held_memory_limit.memories) return;
    this.#dropped = 0;
    allocate();
  }

  /** Copies up to the end of the user memory, and reports 1 more than that. */
  async copy(kernel_memory: WebAssembly.Memory, request: UserCopy): Promise<void> {
    const { handle, address, buffer, length, write, done } = request;
    const user = bytes(await this.#get(handle).promise, address + length);
    const kernel = bytes(kernel_memory, Math.max(buffer + length, done + 4));
    const copied = Math.max(0, Math.min(length, user.length - address));
    const in_user = user.subarray(address, address + copied);
    const in_kernel = kernel.subarray(buffer, buffer + copied);
    if (write) in_user.set(in_kernel);
    else in_kernel.set(in_user);
    const word = new Int32Array(kernel.buffer, done, 1);
    Atomics.store(word, 0, copied + 1);
    Atomics.notify(word, 0);
  }
}

/** The arguments of kernel.copy_memory. */
export interface UserCopy {
  handle: number;
  address: number;
  buffer: number;
  length: number;
  write: boolean;
  done: number;
}
