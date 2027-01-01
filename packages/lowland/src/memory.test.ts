// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { test } from "node:test";
import { memory_buffer } from "./memory.ts";

test("finds what another thread has just added to a memory", () => {
  // V8 can give this thread the old buffer until it notices the growth.
  const memory = {
    buffer: new ArrayBuffer(65536),
    grow(pages: number) {
      assert.equal(pages, 0);
      Object.assign(this, { buffer: new ArrayBuffer(2 * 65536) });
      return 2;
    },
  } as Partial<WebAssembly.Memory> as WebAssembly.Memory;
  assert.equal(memory_buffer(memory, 65536).byteLength, 65536);
  assert.equal(memory_buffer(memory, 65537).byteLength, 2 * 65536);
});
