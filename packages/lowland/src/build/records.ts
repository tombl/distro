// SPDX-License-Identifier: MIT

// Small binary records the build system stores as objects, all integers
// big-endian, each with a canonical encoding.
//
// Locations, "LWL1": where a tree's file bytes live.
//   locations := "LWL1" count:u32 (pack[32] index[32])*     sorted by pack
// A pack is an EROFS image whose file data the tree's files point into; its
// index says which byte ranges of the pack hold which blob. A file found in
// no listed pack is a loose object in the store under its own hash.
//
// Step result, "LWR1": what an exec step's key refers to, so a cached step
// costs one ref and one small object. The output is a tree object with one
// entry, named "out", which is a file, a directory or a symlink.
//   result := "LWR1" length:u32 tree[length] count:u32 (pack[32] index[32])*   sorted by pack
//
// Pack index, "LWP1":
//   index := "LWP1" (blob[32] count:u16 (offset:u64 length:u64)*)*   sorted by blob
// The ranges, in file order, concatenate to the blob's bytes. An offset of
// 2^64-1 is a hole of zeros.

import {
  type Hash,
  type TreeEntry,
  check_hash,
  decode_tree,
  encode_tree,
  from_hex,
  to_hex,
} from "./tree.ts";

export interface PackRef {
  /** The hash of the pack's bytes. */
  readonly pack: Hash;
  /** The hash of the pack's index object. */
  readonly index: Hash;
}

/** A byte range in a pack: [offset, length]. An offset of -1 is a hole of zeros. */
export type Extent = readonly [offset: number, length: number];

const LOCATIONS = [0x4c, 0x57, 0x4c, 0x31]; // "LWL1"
const RESULT = [0x4c, 0x57, 0x52, 0x31]; // "LWR1"
const INDEX = [0x4c, 0x57, 0x50, 0x31]; // "LWP1"
const HOLE = 2n ** 64n - 1n;

function check_magic(bytes: Uint8Array, magic: readonly number[], what: string) {
  if (bytes.length < 4 || magic.some((byte, i) => bytes[i] !== byte))
    throw new TypeError(`not a ${what}`);
}

/** Whether an object is a step result, and not another kind of record. */
export const is_result = (bytes: Uint8Array) => RESULT.every((byte, i) => bytes[i] === byte);

/** Sorts and deduplicates pack references. */
export function normalize_packs(packs: Iterable<PackRef>): PackRef[] {
  const by_pack = new Map<Hash, PackRef>();
  for (const ref of packs) by_pack.set(ref.pack, ref);
  return [...by_pack.values()].sort((a, b) => (a.pack < b.pack ? -1 : a.pack > b.pack ? 1 : 0));
}

export function encode_locations(packs: readonly PackRef[]): Uint8Array<ArrayBuffer> {
  const sorted = normalize_packs(packs);
  const bytes = new Uint8Array(8 + sorted.length * 64);
  bytes.set(LOCATIONS);
  new DataView(bytes.buffer).setUint32(4, sorted.length);
  for (const [i, { pack, index }] of sorted.entries()) {
    check_hash(pack);
    check_hash(index);
    bytes.set(from_hex(pack), 8 + i * 64);
    bytes.set(from_hex(index), 8 + i * 64 + 32);
  }
  return bytes;
}

export function decode_locations(bytes: Uint8Array): PackRef[] {
  check_magic(bytes, LOCATIONS, "locations record");
  const count = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4);
  if (bytes.length !== 8 + count * 64) throw new TypeError("truncated locations record");
  const packs: PackRef[] = [];
  for (let i = 0; i < count; i++) {
    const at = 8 + i * 64;
    packs.push({
      pack: to_hex(bytes.subarray(at, at + 32)),
      index: to_hex(bytes.subarray(at + 32, at + 64)),
    });
  }
  return packs;
}

export function encode_index(blobs: ReadonlyMap<Hash, readonly Extent[]>): Uint8Array<ArrayBuffer> {
  const keys = [...blobs.keys()].sort();
  let length = 4;
  for (const key of keys) length += 34 + blobs.get(key)!.length * 16;
  const bytes = new Uint8Array(length);
  const view = new DataView(bytes.buffer);
  bytes.set(INDEX);
  let at = 4;
  for (const key of keys) {
    const extents = blobs.get(key)!;
    if (extents.length > 0xffff)
      throw new RangeError(`the file ${key} is in ${extents.length} pieces, more than 65535`);
    bytes.set(from_hex(key), at);
    view.setUint16(at + 32, extents.length);
    at += 34;
    for (const [offset, length] of extents) {
      view.setBigUint64(at, offset < 0 ? HOLE : BigInt(offset));
      view.setBigUint64(at + 8, BigInt(length));
      at += 16;
    }
  }
  return bytes;
}

export function decode_index(bytes: Uint8Array): Map<Hash, Extent[]> {
  check_magic(bytes, INDEX, "pack index");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const blobs = new Map<Hash, Extent[]>();
  let at = 4;
  while (at < bytes.length) {
    if (at + 34 > bytes.length) throw new TypeError("truncated pack index");
    const blob = to_hex(bytes.subarray(at, at + 32));
    const count = view.getUint16(at + 32);
    at += 34;
    if (at + count * 16 > bytes.length) throw new TypeError("truncated pack index");
    const extents: Extent[] = [];
    for (let i = 0; i < count; i++, at += 16) {
      const offset = view.getBigUint64(at);
      extents.push([offset === HOLE ? -1 : Number(offset), Number(view.getBigUint64(at + 8))]);
    }
    blobs.set(blob, extents);
  }
  return blobs;
}

/** A step's output, and where the bytes of its files live. */
export interface StepResult {
  /** The output, as a tree entry named "out". */
  readonly output: TreeEntry;
  readonly packs: readonly PackRef[];
}

export function encode_result({ output, packs }: StepResult): Uint8Array<ArrayBuffer> {
  const tree = encode_tree([output]);
  const locations = encode_locations(packs);
  const bytes = new Uint8Array(8 + tree.length + locations.length - 4);
  bytes.set(RESULT);
  new DataView(bytes.buffer).setUint32(4, tree.length);
  bytes.set(tree, 8);
  bytes.set(locations.subarray(4), 8 + tree.length);
  return bytes;
}

export function decode_result(bytes: Uint8Array): StepResult {
  check_magic(bytes, RESULT, "step result");
  if (bytes.length < 8) throw new TypeError("truncated step result");
  const length = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4);
  if (bytes.length < 12 + length) throw new TypeError("truncated step result");
  const entries = decode_tree(bytes.subarray(8, 8 + length));
  if (entries.length !== 1 || entries[0]!.name !== "out")
    throw new TypeError("a step result has one entry, out");
  const locations = new Uint8Array(bytes.length - 8 - length + 4);
  locations.set(LOCATIONS);
  locations.set(bytes.subarray(8 + length), 4);
  return { output: entries[0]!, packs: decode_locations(locations) };
}
