// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { copy_nonzero_pages } from "./nonzero-pages.ts";

const PAGE = 4096;

test("copies the pages that hold a non-zero byte, and only those", () => {
  const source = new WebAssembly.Memory({ initial: 2, maximum: 4, shared: true });
  const from = new Uint8Array(source.buffer);
  from[0] = 1; // The first byte of page 0,
  from[2 * PAGE - 1] = 2; // and the last of page 1.
  from[5 * PAGE + 63] = 3; // Both sides of a boundary between two 64-byte steps.
  from[7 * PAGE + 64] = 4;
  from[9 * PAGE + 2048] = 5;
  from[from.length - 1] = 6;

  // A page that is copied loses its mark.
  const destination = new WebAssembly.Memory({ initial: 2, maximum: 4, shared: true });
  const to = new Uint8Array(destination.buffer);
  for (let page = 0; page < to.length; page += PAGE) to[page + 100] = 0xee;
  copy_nonzero_pages(source, destination);

  const copied = [];
  for (let page = 0; page < to.length / PAGE; page++) {
    const contents = to.subarray(page * PAGE, (page + 1) * PAGE);
    if (contents[100] === 0xee) continue;
    copied.push(page);
    assert.deepEqual(contents, from.subarray(page * PAGE, (page + 1) * PAGE));
  }
  assert.deepEqual(copied, [0, 1, 5, 7, 9, 31]);
});
