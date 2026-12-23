// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { Struct, U16LE, U32LE, U64LE } from "../../src/bytes/index.ts";

const Pair = Struct({ first: U16LE, second: U16LE });
const Record = Struct({ size: U32LE, id: U64LE, pair: Pair });

test("a struct is written where it belongs and nowhere else", () => {
  const bytes = new Uint8Array(32).fill(0xff);
  // The view itself starts partway into its buffer.
  const view = new DataView(bytes.buffer, 4);
  Record.set(view, 8, { size: 1, id: 2n, pair: { first: 3, second: 4 } });
  assert.deepEqual(
    [...bytes],
    [
      ...Array(12).fill(0xff),
      ...[1, 0, 0, 0],
      ...[2, 0, 0, 0, 0, 0, 0, 0],
      ...[3, 0, 4, 0],
      ...Array(4).fill(0xff),
    ],
  );
  const record = Record.get(view, 8);
  assert.deepEqual([record.size, record.id, record.pair.first, record.pair.second], [1, 2n, 3, 4]);
});

test("a struct read from one place can be written to another", () => {
  const view = new DataView(new ArrayBuffer(32));
  Record.set(view, 0, { size: 1, id: 2n, pair: { first: 3, second: 4 } });
  Record.set(view, 16, Record.get(view, 0));
  assert.deepEqual(new Uint8Array(view.buffer, 16), new Uint8Array(view.buffer, 0, 16));
});

test("a field missing from the value keeps its bytes", () => {
  const view = new DataView(new ArrayBuffer(4));
  Pair.set(view, 0, { first: 1, second: 2 });
  Pair.set(view, 0, { second: 3 } as { first: number; second: number });
  assert.equal(view.getUint16(0, true), 1);
  assert.equal(view.getUint16(2, true), 3);
});
