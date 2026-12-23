// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { test } from "node:test";
import { Samples, ticks } from "./data.ts";

test("partial chunks, CRLF and unterminated samples keep their order", () => {
  const data = new Samples();
  data.push("# A comment\r\nLoad\r\n0.5\n1.");
  assert.deepEqual(data.rows, [[1, 0.5]]);
  data.push("5\n-8", true);
  assert.deepEqual(data.labels, ["Sample", "Load"]);
  assert.deepEqual(data.rows, [
    [1, 0.5],
    [2, 1.5],
    [3, -8],
  ]);
});

test("series may share x coordinates or travel backwards", () => {
  const data = new Samples();
  data.push("s, in, out\n3, 1.25, 5e-1\n3,0,3\n1,-1,0", true);
  assert.deepEqual(data.rows, [
    [3, 1.25, 0.5],
    [3, 0, 3],
    [1, -1, 0],
  ]);
  assert.deepEqual([data.xmin, data.xmax, data.ymin, data.ymax], [1, 3, -1, 3]);
  assert.deepEqual(data.labels, ["s", "in", "out"]);
});

test("invalid input reports the physical line and keeps earlier results", () => {
  const data = new Samples();
  assert.throws(() => data.push("1 2\n\n# skip\n3,\n", true), /Line 4/);
  assert.deepEqual(data.rows, [[1, 2]]);
  assert.throws(() => data.push("4\n"), /Line 5/);
});

test("flat and fractional ranges have finite tick labels", () => {
  assert.deepEqual(ticks(3, 3, 10), [3]);
  assert.deepEqual(ticks(-0.2, 0.2, 4), [-0.2, -0.1, 0, 0.1, 0.2]);
  assert.ok(ticks(1e13, 1e13 + 0.01, 6).length <= 7);
});
