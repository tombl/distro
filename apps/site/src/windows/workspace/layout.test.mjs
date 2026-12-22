// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { test } from "node:test";
import { arrange, folded, gap, insert, remove, splitAt, swap, tiles } from "./layout.ts";

const stage = { x: 0, y: 0, w: 1200, h: 640 };

test("a held divider projects one boundary without changing the committed tree", () => {
  const tree = insert(insert(1, 1, 2, "x"), 2, 3, "y");
  const before = tiles(tree, stage);
  const projected = new Map();
  arrange(tree, stage, (id, box) => projected.set(id, box), undefined, { node: tree, edge: 400 });
  assert.equal(projected.get(1).w, 400);
  for (const id of [2, 3]) {
    const { x, w } = projected.get(id);
    assert.equal(x, 400 + gap);
    assert.equal(x + w, stage.w);
  }
  assert.deepEqual(tiles(tree, stage), before);
  assert.equal(folded(tree, { w: 390, h: 720 }), true);
  assert.deepEqual(remove(tree, 3), insert(1, 1, 2, "x"));
});

test("split targeting keeps a nearby edge through small reversals and lets go at the centre", () => {
  const left = splitAt(1, stage, 120, 320, "", 4);
  assert.equal(left.axis, "x");
  assert.equal(left.first, true);
  assert.equal(splitAt(1, stage, 320, 320, "", 4), undefined);
  assert.equal(splitAt(1, stage, 320, 320, left.key, 4).key, left.key);
  assert.equal(splitAt(1, stage, 600, 320, left.key, 4), undefined);
  assert.equal(splitAt(1, stage, 600, 25, left.key, 4).axis, "y");
});

test("small panes only offer splits that fit both children", () => {
  const tree = insert(1, 1, 2, "x");
  const narrow = { ...stage, w: 800 };
  assert.equal(splitAt(tree, narrow, 5, 320, "", 4), undefined);
  assert.equal(splitAt(tree, narrow, 600, 5, "", 4).node, tree);
});

test("one edge offers a pane, its column and the workspace, in that order", () => {
  const column = insert(1, 1, 2, "y");
  const tree = insert(column, column, 3, "x");
  const incoming = insert(4, 4, 5, "y");
  const at = (x) => splitAt(tree, stage, x, 125, "", 4);
  assert.equal(at(80).node, 1);
  assert.equal(at(26).node, column);
  assert.equal(at(4).node, tree);
  assert.equal(at(598).node, column);
  const joined = insert(tree, at(26).node, incoming, "x", true);
  assert.equal(joined.a.a, incoming);
  assert.equal(joined.a.b, column);
  assert.equal(joined.b, 3);
  assert.equal(splitAt(tree, stage, 80, 125, "", incoming), undefined);
});

test("swapping two panes leaves every boundary where it was", () => {
  const tree = { ...insert(insert(1, 1, 2, "x"), 2, 3, "y"), ratio: 0.3 };
  const before = tiles(tree, stage);
  const after = tiles(swap(tree, 1, 3), stage);
  assert.deepEqual(after.get(3), before.get(1));
  assert.deepEqual(after.get(1), before.get(3));
  assert.deepEqual(after.get(2), before.get(2));
});
