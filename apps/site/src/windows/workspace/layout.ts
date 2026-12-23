// SPDX-License-Identifier: MIT
// Leaves identify views. All geometry is in the workspace's coordinate system.
export type Axis = "x" | "y";
export type Tree = number | Split;
export type Split = { axis: Axis; ratio: number; a: Tree; b: Tree };
export type Box = { x: number; y: number; w: number; h: number };
export type Size = Pick<Box, "w" | "h">;
export const minimum = { w: 288, h: 180 };
export const gap = 8;

export function leaves(tree: Tree): number[] {
  return typeof tree === "number" ? [tree] : [...leaves(tree.a), ...leaves(tree.b)];
}
export function insert(tree: Tree, target: Tree, id: Tree, axis: Axis, first = false): Tree {
  if (tree === target) return { axis, ratio: 0.5, a: first ? id : target, b: first ? target : id };
  if (typeof tree === "number") return tree;
  return {
    ...tree,
    a: insert(tree.a, target, id, axis, first),
    b: insert(tree.b, target, id, axis, first),
  };
}
export function remove(tree: Tree, id: number): Tree | undefined {
  if (typeof tree === "number") return tree === id ? undefined : tree;
  const a = remove(tree.a, id),
    b = remove(tree.b, id);
  if (a === undefined) return b;
  if (b === undefined) return a;
  return { ...tree, a, b };
}
export function swap(tree: Tree, one: number, two: number): Tree {
  if (typeof tree === "number") return tree === one ? two : tree === two ? one : tree;
  return { ...tree, a: swap(tree.a, one, two), b: swap(tree.b, one, two) };
}
export function required(tree: Tree): Size {
  if (typeof tree === "number") return minimum;
  const a = required(tree.a),
    b = required(tree.b);
  return tree.axis === "x"
    ? { w: a.w + b.w + gap, h: Math.max(a.h, b.h) }
    : { h: a.h + b.h + gap, w: Math.max(a.w, b.w) };
}
export function folded(tree: Tree, size: Size) {
  const min = required(tree);
  return size.w < 620 || size.w < min.w || size.h < min.h;
}
export function axisFor(box: Size, axis?: Axis): Axis | undefined {
  const right = box.w >= 2 * minimum.w + gap,
    below = box.h >= 2 * minimum.h + gap;
  if (axis) return (axis === "x" ? right : below) ? axis : undefined;
  if (right && below) return box.w >= box.h ? "x" : "y";
  return right ? "x" : below ? "y" : undefined;
}
export function arrange(
  tree: Tree,
  box: Box,
  leaf: (id: number, b: Box) => void,
  divider?: (s: Split, box: Box, line: Box) => void,
  held?: { node: Split; edge: number },
) {
  function place(t: Tree, r: Box) {
    if (typeof t === "number") return leaf(t, r);
    const k = t.axis,
      d = k === "x" ? "w" : "h",
      space = r[d] - gap;
    const n = Math.max(
      required(t.a)[d],
      Math.min(
        space - required(t.b)[d],
        held?.node === t ? held.edge : Math.round(t.ratio * space),
      ),
    );
    place(t.a, { ...r, [d]: n });
    place(t.b, { ...r, [k]: r[k] + n + gap, [d]: space - n });
    divider?.(t, r, { ...r, [k]: r[k] + n, [d]: gap });
  }
  place(tree, box);
}

export function tiles(tree: Tree, bounds: Box) {
  const boxes = new Map<number, Box>();
  arrange(tree, bounds, (i, b) => boxes.set(i, b));
  return boxes;
}
// Test against the original layout. Moving a preview edge must never move its hit area.
export function splitAt(
  tree: Tree,
  bounds: Box,
  x: number,
  y: number,
  previous: string,
  incoming: Tree,
) {
  const path: { node: Tree; box: Box }[] = [];
  function visit(node: Tree, box: Box) {
    if (
      x >= box.x - gap / 2 &&
      x <= box.x + box.w + gap / 2 &&
      y >= box.y - gap / 2 &&
      y <= box.y + box.h + gap / 2
    )
      path.push({ node, box });
  }
  // arrange visits children first. Give outer edges first refusal, then work inward.
  arrange(tree, bounds, visit, visit);
  const added = required(incoming);
  for (const [depth, { node, box }] of path.reverse().entries()) {
    const min = required(node);
    let best;
    let score = 1;
    for (const axis of ["x", "y"] as const) {
      const d = axis === "x" ? "w" : "h",
        other = d === "w" ? "h" : "w";
      if (min[d] + gap + added[d] > box[d] || added[other] > box[other]) continue;
      const offset = (axis === "x" ? x : y) - box[axis];
      const first = offset < box[d] / 2;
      const key = depth + ":" + box.x + "," + box.y + axis + first;
      // A broad zone inside a pane, narrower bands where ancestors share its edge.
      const leaf = typeof node === "number";
      const band = leaf ? box[d] * 0.245 : Math.min(18 * (depth + 1), box[d] * 0.18);
      const bias = previous === key ? (leaf ? box[d] * 0.055 : 4) : 0;
      const distance = (Math.min(offset, box[d] - offset) - bias) / band;
      if (distance < score) {
        score = distance;
        best = { node, box, axis, first, key };
      }
    }
    if (best) return best;
  }
}
