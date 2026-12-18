// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  copy_nonzero_pages,
  for_nonzero_pages,
  NONZERO_PAGES_WASM,
} from "../../src/machine/nonzero-pages.ts";

const PAGE = 4096;

function wasm_tools(args: string[], input: Uint8Array | string): Uint8Array {
  try {
    return new Uint8Array(execFileSync("wasm-tools", args, { input }));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error("wasm-tools is not on PATH; run the tests inside `nix develop`");
    }
    throw error;
  }
}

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
  assert.equal(
    for_nonzero_pages(memory, length, (start, run) => runs.push([start, run])),
    true,
  );
  return runs;
}

test("the embedded scanner is the text in its comment", () => {
  const source = readFileSync(
    new URL("../../src/machine/nonzero-pages.ts", import.meta.url),
    "utf8",
  );
  const comment = /\/\*[^]*?\n( \* \(module[^]*?)\n \*\//.exec(source)?.[1];
  assert.ok(comment, "no module text in the comment");
  const text = comment.replace(/^ \* ?/gm, "");
  const assembled = wasm_tools(["strip", "-a"], wasm_tools(["parse"], text));
  assert.deepEqual(Buffer.from(assembled).toString("base64"), NONZERO_PAGES_WASM);
});

test("reports runs of non-zero pages, including at the edges", () => {
  const memory = shared_memory(2); // 32 pages of 4 KiB
  const bytes = new Uint8Array(memory.buffer);
  const length = bytes.length;
  assert.deepEqual(scan(memory, length), []);

  bytes[0] = 1; // first byte of page 0
  bytes[2 * PAGE - 1] = 1; // last byte of page 1, so 0-1 is one run
  bytes[5 * PAGE + 63] = 1; // the end of the first 64-byte block
  bytes[6 * PAGE + 64] = 1; // the start of the second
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

test("copies only the non-zero pages into a fresh memory", () => {
  const source = shared_memory(2);
  const from = new Uint8Array(source.buffer);
  for (let i = 0; i < from.length; i += 3 * PAGE + 17) from[i] = (i % 251) + 1;
  from[from.length - 1] = 9;

  const destination = shared_memory(2);
  const to = new Uint8Array(destination.buffer);
  // Mark the pages the copy must leave alone, to see that it does.
  const skipped = new Set<number>();
  for (let page = 0; page < from.length; page += PAGE) {
    if (!from.subarray(page, page + PAGE).some((byte) => byte !== 0)) {
      skipped.add(page);
      to[page] = 0xee;
    }
  }
  assert.ok(skipped.size > 0);

  copy_nonzero_pages(source, to, from.length);
  for (let page = 0; page < from.length; page += PAGE) {
    if (skipped.has(page)) assert.equal(to[page], 0xee, `page ${page / PAGE} was written`);
    else assert.deepEqual(to.subarray(page, page + PAGE), from.subarray(page, page + PAGE));
  }
});
