// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { zero_memory, zero_memory_in_js } from "../../src/machine/scrub.ts";

function dirty_memory(pages: number) {
  const memory = new WebAssembly.Memory({ initial: pages, maximum: pages * 2, shared: true });
  const bytes = new Uint8Array(memory.buffer);
  let seed = 1;
  const random = () => (seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32;
  for (let i = 0; i < 300; i++) bytes[Math.floor(random() * bytes.length)] = 1 + (i % 255);
  // The first and last bytes of the memory and of its 64-byte blocks.
  bytes[0] = 1;
  bytes[63] = 1;
  bytes[64] = 1;
  bytes[bytes.length - 1] = 1;
  return memory;
}

for (const [name, zero] of [
  ["zero_memory", zero_memory],
  ["zero_memory_in_js", zero_memory_in_js],
] as const) {
  test(`${name} zeroes every byte`, () => {
    const memory = dirty_memory(3);
    zero(memory);
    assert(new Uint8Array(memory.buffer).every((byte) => byte === 0));
  });

  test(`${name} zeroes the pages a grow added`, () => {
    const memory = dirty_memory(1);
    memory.grow(1);
    new Uint8Array(memory.buffer)[memory.buffer.byteLength - 1] = 1;
    zero(memory);
    assert(new Uint8Array(memory.buffer).every((byte) => byte === 0));
  });
}

test("zero_memory scrubs the same memory again, after it grew", () => {
  const memory = dirty_memory(2);
  zero_memory(memory);
  memory.grow(1);
  const bytes = new Uint8Array(memory.buffer);
  bytes[12345] = 7;
  bytes[bytes.length - 1] = 7;
  zero_memory(memory);
  assert(new Uint8Array(memory.buffer).every((byte) => byte === 0));
});
