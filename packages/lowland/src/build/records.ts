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

import { Bytes, Reader, Struct, U16BE, U32BE, U64BE } from "../bytes/index.ts";
import { type Hash, Sha256, type TreeEntry, check_hash, decode_tree, encode_tree } from "./tree.ts";

export interface PackRef {
  /** The hash of the pack's bytes. */
  readonly pack: Hash;
  /** The hash of the pack's index object. */
  readonly index: Hash;
}

/** A byte range in a pack: [offset, length]. An offset of -1 is a hole of zeros. */
export type Extent = readonly [offset: number, length: number];

const LOCATIONS = 0x4c574c31; // "LWL1"
const RESULT = 0x4c575231; // "LWR1"
const INDEX = 0x4c575031; // "LWP1"
const HOLE = 2n ** 64n - 1n;

class PackEntry extends Struct({
  pack: Sha256,
  index: Sha256,
}) {}

/** `count` extents follow it. */
class BlobHeader extends Struct({
  blob: Sha256,
  count: U16BE,
}) {}

class ExtentEntry extends Struct({
  offset: U64BE,
  length: U64BE,
}) {}

/** Starts a record that begins with `magic`. */
function start(magic: number) {
  const bytes = new Bytes();
  bytes.alloc(U32BE).value = magic;
  return bytes;
}

/** Reads a record from after its magic. */
function open(bytes: Uint8Array, magic: number, what: string) {
  const reader = new Reader(bytes);
  if (reader.struct(U32BE) !== magic) throw new TypeError(`not a ${what}`);
  return reader;
}

/** Whether an object is a step result, and not another kind of record. */
export const is_result = (bytes: Uint8Array) =>
  bytes.length >= U32BE.size && new Reader(bytes).struct(U32BE) === RESULT;

/** Sorts and deduplicates pack references. */
export function normalize_packs(packs: Iterable<PackRef>): PackRef[] {
  const by_pack = new Map<Hash, PackRef>();
  for (const ref of packs) by_pack.set(ref.pack, ref);
  return [...by_pack.values()].sort((a, b) => (a.pack < b.pack ? -1 : a.pack > b.pack ? 1 : 0));
}

/** Writes `count:u32 (pack[32] index[32])*`, which ends a record. */
function write_packs(bytes: Bytes, packs: readonly PackRef[]) {
  const sorted = normalize_packs(packs);
  bytes.alloc(U32BE).value = sorted.length;
  for (const { pack, index } of sorted) {
    check_hash(pack);
    check_hash(index);
    bytes.alloc(PackEntry).value = { pack, index };
  }
}

function read_packs(reader: Reader, end: number): PackRef[] {
  const packs: PackRef[] = [];
  for (let count = reader.struct(U32BE); count > 0; count--) {
    const { pack, index } = reader.struct(PackEntry);
    packs.push({ pack, index });
  }
  if (reader.offset !== end) throw new TypeError("a record has bytes after its packs");
  return packs;
}

export function encode_locations(packs: readonly PackRef[]): Uint8Array<ArrayBuffer> {
  const bytes = start(LOCATIONS);
  write_packs(bytes, packs);
  return bytes.array;
}

export function decode_locations(bytes: Uint8Array): PackRef[] {
  return read_packs(open(bytes, LOCATIONS, "locations record"), bytes.length);
}

export function encode_index(blobs: ReadonlyMap<Hash, readonly Extent[]>): Uint8Array<ArrayBuffer> {
  const bytes = start(INDEX);
  for (const blob of [...blobs.keys()].sort()) {
    const extents = blobs.get(blob)!;
    if (extents.length > 0xffff)
      throw new RangeError(`the file ${blob} is in ${extents.length} pieces, more than 65535`);
    bytes.alloc(BlobHeader).value = { blob, count: extents.length };
    for (const [offset, length] of extents) {
      bytes.alloc(ExtentEntry).value = {
        offset: offset < 0 ? HOLE : BigInt(offset),
        length: BigInt(length),
      };
    }
  }
  return bytes.array;
}

export function decode_index(bytes: Uint8Array): Map<Hash, Extent[]> {
  const reader = open(bytes, INDEX, "pack index");
  const blobs = new Map<Hash, Extent[]>();
  while (reader.offset < bytes.length) {
    const { blob, count } = reader.struct(BlobHeader);
    const extents: Extent[] = [];
    for (let i = 0; i < count; i++) {
      const { offset, length } = reader.struct(ExtentEntry);
      extents.push([offset === HOLE ? -1 : Number(offset), Number(length)]);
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
  const bytes = start(RESULT);
  bytes.alloc(U32BE).value = tree.length;
  bytes.append(tree);
  write_packs(bytes, packs);
  return bytes.array;
}

export function decode_result(bytes: Uint8Array): StepResult {
  const reader = open(bytes, RESULT, "step result");
  const entries = decode_tree(reader.bytes(reader.struct(U32BE)));
  if (entries.length !== 1 || entries[0]!.name !== "out")
    throw new TypeError("a step result has one entry, out");
  return { output: entries[0]!, packs: read_packs(reader, bytes.length) };
}
