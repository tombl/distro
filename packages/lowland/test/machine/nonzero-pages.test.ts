// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { for_nonzero_pages } from "../../src/machine/nonzero-pages.ts";

const PAGE = 4096;

function shared_memory(pages: number) {
  return new WebAssembly.Memory({ initial: pages, maximum: pages * 2, shared: true });
}

// The non-zero runs, found byte by byte.
function reference_runs(bytes: Uint8Array, length: number): [number, number][] {
  const runs: [number, number][] = [];
  for (let page = 0; page < length; page += PAGE) {
    if (!bytes.subarray(page, page + PAGE).some((byte) => byte !== 0)) continue;
    const last = runs.at(-1);
    if (last && last[0] + last[1] === page) last[1] += PAGE;
    else runs.push([page, PAGE]);
  }
  return runs;
}

function scan(memory: WebAssembly.Memory, length: number) {
  const runs: [number, number][] = [];
  for_nonzero_pages(memory, length, (start, run) => runs.push([start, run]));
  return runs;
}

test("reports runs of non-zero pages, including at the edges", () => {
  const memory = shared_memory(2); // 32 pages of 4 KiB
  const bytes = new Uint8Array(memory.buffer);
  const length = bytes.length;
  assert.deepEqual(scan(memory, length), []);

  bytes[0] = 1; // first byte of page 0
  bytes[2 * PAGE - 1] = 1; // last byte of page 1, so 0-1 is one run
  bytes[5 * PAGE + 31] = 1; // the end of the first 32-byte block
  bytes[6 * PAGE + 32] = 1; // the start of the second
  bytes[7 * PAGE + 2048] = 1;
  bytes[length - 1] = 1; // last byte of the last page
  assert.deepEqual(scan(memory, length), [
    [0, 2 * PAGE],
    [5 * PAGE, 3 * PAGE],
    [length - PAGE, PAGE],
  ]);
  assert.deepEqual(scan(memory, length), reference_runs(bytes, length));

  // A shorter length ends the last run there.
  assert.deepEqual(scan(memory, 6 * PAGE), [
    [0, 2 * PAGE],
    [5 * PAGE, PAGE],
  ]);
});

test("matches a byte-by-byte scan of random sparse memory", () => {
  const memory = shared_memory(4);
  const bytes = new Uint8Array(memory.buffer);
  let seed = 1;
  const random = () => (seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32;
  for (let i = 0; i < 300; i++) bytes[Math.floor(random() * bytes.length)] = 1 + (i % 255);
  assert.deepEqual(scan(memory, bytes.length), reference_runs(bytes, bytes.length));
});
