// SPDX-License-Identifier: MIT

// The identity of a filesystem tree, independent of any image format.
//
//   blob hash = sha256(file bytes)
//   tree hash = sha256(tree object)
//
// A tree object, version 1, all integers big-endian:
//
//   tree  := "LWT1" entry*          entries strictly increasing by name bytes
//   entry := kind:u8 mode:u16 nlen:u8 name[nlen] body
//     1 file:    size:u64 sha256(bytes)[32]
//     2 dir:     sha256(tree object)[32]
//     3 symlink: tlen:u16 target[tlen]      1 <= tlen <= 4095, no NUL
//
// Names are 1 to 255 bytes with no "/" or NUL, and never "." or "..". A mode
// is permission bits only; `kind` is the type. The root has no entry and its
// mode is 0755. Everything is owned by root with mtime 0, and there are no
// xattrs, hard links, devices, fifos or sockets. The decoder checks the
// canonical ordering and representation directly on the bytes.
//
// Symlink targets are inline: they are tiny, and a mount keeps them in its
// metadata anyway. A file entry carries its size, which lets a tree object
// alone lay out a mount.

import { Bytes, Reader, Struct, type Type, U16BE, U32BE, U64BE, U8 } from "../bytes/index.ts";

/** 64 lowercase hex digits: a SHA-256. */
export type Hash = string;

export type TreeEntry =
  | {
      readonly name: string;
      readonly kind: "file";
      readonly mode: number;
      readonly size: number;
      readonly hash: Hash;
    }
  | { readonly name: string; readonly kind: "dir"; readonly mode: number; readonly hash: Hash }
  | {
      readonly name: string;
      readonly kind: "symlink";
      readonly mode: number;
      readonly target: string;
    };

/** The store lacks an object that something in it refers to. */
export class MissingObject extends Error {}

/** The mode of every tree's root directory. */
export const ROOT_MODE = 0o755;

const MAGIC = 0x4c575431; // "LWT1"
const KIND = { file: 1, dir: 2, symlink: 3 } as const;
const HASH = /^[0-9a-f]{64}$/;

const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0"));

export function to_hex(bytes: Uint8Array): Hash {
  let hex = "";
  for (const byte of bytes) hex += HEX[byte];
  return hex;
}

export function from_hex(hex: string): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(hex.length >> 1);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = (NIBBLE[hex.charCodeAt(i * 2)]! << 4) | NIBBLE[hex.charCodeAt(i * 2 + 1)]!;
  }
  return bytes;
}

const NIBBLE = new Uint8Array(128);
for (let i = 0; i < 10; i++) NIBBLE[48 + i] = i;
for (let i = 0; i < 6; i++) NIBBLE[97 + i] = 10 + i;

/** A SHA-256 as its 32 bytes. */
export const Sha256: Type<Hash> = {
  get(dv, offset) {
    return to_hex(new Uint8Array(dv.buffer, dv.byteOffset + offset, 32));
  },
  set(dv, offset, hash) {
    new Uint8Array(dv.buffer, dv.byteOffset + offset, 32).set(from_hex(hash));
  },
  size: 32,
};

/** The name follows it, then the body of the entry's kind. */
class EntryHeader extends Struct({
  kind: U8,
  mode: U16BE,
  name_length: U8,
}) {}

class FileBody extends Struct({
  size: U64BE,
  hash: Sha256,
}) {}

export const is_hash = (text: string) => HASH.test(text);

export function check_hash(hash: string, what = "hash"): void {
  if (!is_hash(hash)) throw new TypeError(`a ${what} is 64 lowercase hex digits, got ${hash}`);
}

const encoder = new TextEncoder();
// A leading U+FEFF is part of a filename or link target.
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const ABOVE_BMP_START = /[\ud800-\uffff]/;

/** Compares names as UTF-8 bytes, the order tree objects sort entries in. */
export function compare_names(a: string, b: string): number {
  if (a === b) return 0;
  // UTF-16 order matches UTF-8 byte order below the surrogates.
  if (!ABOVE_BMP_START.test(a) && !ABOVE_BMP_START.test(b)) return a < b ? -1 : 1;
  const x = encoder.encode(a);
  const y = encoder.encode(b);
  const length = Math.min(x.length, y.length);
  for (let i = 0; i < length; i++) if (x[i] !== y[i]) return x[i]! - y[i]!;
  return x.length - y.length;
}

function check_name(name: string, bytes: Uint8Array) {
  if (
    bytes.length === 0 ||
    bytes.length > 255 ||
    !name.isWellFormed() ||
    name === "." ||
    name === ".." ||
    name.includes("/") ||
    name.includes("\0")
  ) {
    throw new TypeError(`invalid tree entry name ${JSON.stringify(name)}`);
  }
}

/** Encodes entries, which must be sorted by name, as a canonical tree object. */
export function encode_tree(entries: readonly TreeEntry[]): Uint8Array<ArrayBuffer> {
  const bytes = new Bytes();
  bytes.alloc(U32BE).value = MAGIC;
  for (const [i, entry] of entries.entries()) {
    const name = encoder.encode(entry.name);
    check_name(entry.name, name);
    if (i > 0 && compare_names(entries[i - 1]!.name, entry.name) >= 0) {
      throw new TypeError(`tree entries are not strictly sorted at ${JSON.stringify(entry.name)}`);
    }
    if (!Number.isInteger(entry.mode) || entry.mode < 0 || entry.mode > 0o7777) {
      throw new TypeError(`${entry.name}: a mode is permission bits, got ${entry.mode}`);
    }
    bytes.alloc(EntryHeader).value = {
      kind: KIND[entry.kind],
      mode: entry.mode,
      name_length: name.length,
    };
    bytes.append(name);
    if (entry.kind === "file") {
      check_hash(entry.hash, "blob hash");
      if (!Number.isSafeInteger(entry.size) || entry.size < 0) {
        throw new TypeError(`${entry.name}: invalid size ${entry.size}`);
      }
      bytes.alloc(FileBody).value = { size: BigInt(entry.size), hash: entry.hash };
    } else if (entry.kind === "dir") {
      check_hash(entry.hash, "tree hash");
      bytes.alloc(Sha256).value = entry.hash;
    } else {
      const target = encoder.encode(entry.target);
      if (
        !entry.target.isWellFormed() ||
        target.length < 1 ||
        target.length > 4095 ||
        target.includes(0)
      ) {
        throw new TypeError(`${entry.name}: invalid symlink target`);
      }
      bytes.alloc(U16BE).value = target.length;
      bytes.append(target);
    }
  }
  return bytes.array;
}

/** Decodes a tree object, rejecting any that is not canonical. */
export function decode_tree(bytes: Uint8Array): TreeEntry[] {
  const reader = new Reader(bytes);
  if (reader.struct(U32BE) !== MAGIC) throw new TypeError("not a tree object");
  const entries: TreeEntry[] = [];
  let previous: Uint8Array | undefined;
  const fail = (why: string): never => {
    throw new TypeError(`tree object is not canonical: ${why}`);
  };
  while (reader.offset < bytes.length) {
    const { kind, mode, name_length } = reader.struct(EntryHeader);
    // The checks encode_tree makes, on the bytes: a valid, strictly sorted name
    // and permission bits only. The fatal UTF-8 decoder rejects overlong forms.
    const name_bytes = reader.bytes(name_length);
    if (name_length === 0 || name_bytes.includes(0x2f) || name_bytes.includes(0))
      fail("an invalid name");
    if (name_length <= 2 && name_bytes.every((byte) => byte === 0x2e)) fail("a . or .. entry");
    if (previous && compare_bytes(previous, name_bytes) >= 0) fail("entries out of order");
    if (mode > 0o7777) fail("a mode with type bits");
    previous = name_bytes;
    const name = decoder.decode(name_bytes);
    if (kind === KIND.file) {
      const { size, hash } = reader.struct(FileBody);
      if (size > BigInt(Number.MAX_SAFE_INTEGER)) fail("a file too large");
      entries.push({ name, kind: "file", mode, size: Number(size), hash });
    } else if (kind === KIND.dir) {
      entries.push({ name, kind: "dir", mode, hash: reader.struct(Sha256) });
    } else if (kind === KIND.symlink) {
      const target = reader.bytes(reader.struct(U16BE));
      if (target.length < 1 || target.length > 4095 || target.includes(0))
        fail("an invalid symlink target");
      entries.push({ name, kind: "symlink", mode, target: decoder.decode(target) });
    } else {
      throw new TypeError(`unknown tree entry kind ${kind}`);
    }
  }
  return entries;
}

function compare_bytes(a: Uint8Array, b: Uint8Array): number {
  const length = Math.min(a.length, b.length);
  for (let i = 0; i < length; i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return a.length - b.length;
}

/** Sorts entries into tree-object order. */
export function sort_entries<T extends { readonly name: string }>(entries: Iterable<T>): T[] {
  return [...entries].sort((a, b) => compare_names(a.name, b.name));
}
