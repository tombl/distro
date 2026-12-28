// SPDX-License-Identifier: MIT

// EROFS on-disk structures, constants and small helpers, after the kernel's
// fs/erofs/erofs_fs.h, which is the authority for everything here.

import { FixedArray, I64LE, Struct, U16LE, U32LE, U64LE, U8 } from "../bytes/index.ts";

export const SUPER_OFFSET = 1024;
export const SUPER_MAGIC = 0xe0f5e1e2;
export const NULL_ADDR = 0xffffffff;

export const COMPAT_SB_CHKSUM = 0x1;
export const COMPAT_MTIME = 0x2;
export const COMPAT_PLAIN_XATTR_PFX = 0x10;

export const INCOMPAT_LZ4_0PADDING = 0x1;
/** Also BIG_PCLUSTER. */
export const INCOMPAT_COMPR_CFGS = 0x2;
export const INCOMPAT_CHUNKED_FILE = 0x4;
/** Also COMPR_HEAD2. */
export const INCOMPAT_DEVICE_TABLE = 0x8;
export const INCOMPAT_ZTAILPACKING = 0x10;
/** Also DEDUPE. */
export const INCOMPAT_FRAGMENTS = 0x20;
export const INCOMPAT_48BIT = 0x80;
export const INCOMPAT_METABOX = 0x100;
export const INCOMPAT_KNOWN = 0x1ff;

export const FLAT_PLAIN = 0;
export const COMPRESSED_FULL = 1;
export const FLAT_INLINE = 2;
export const COMPRESSED_COMPACT = 3;
export const CHUNK_BASED = 4;

export const CHUNK_FORMAT_BLKBITS_MASK = 0x1f;
export const CHUNK_FORMAT_INDEXES = 0x20;
export const CHUNK_FORMAT_48BIT = 0x40;

export const I_NLINK_1_BIT = 4;
export const NAME_LEN = 255;

/** The superblock without extension slots. */
export class SuperBlock extends Struct({
  magic: U32LE,
  checksum: U32LE,
  feature_compat: U32LE,
  blkszbits: U8,
  sb_extslots: U8,
  root_nid: U16LE,
  inos: U64LE,
  epoch: I64LE,
  fixed_nsec: U32LE,
  blocks: U32LE,
  meta_blkaddr: U32LE,
  xattr_blkaddr: U32LE,
  uuid: FixedArray(U8, 16),
  volume_name: FixedArray(U8, 16),
  feature_incompat: U32LE,
  available_compr_algs: U16LE,
  extra_devices: U16LE,
  devt_slotoff: U16LE,
  dirblkbits: U8,
  xattr_prefix_count: U8,
  xattr_prefix_start: U32LE,
  packed_nid: U64LE,
  reserved: FixedArray(U8, 24),
}) {}

export class DeviceSlot extends Struct({
  tag: FixedArray(U8, 64),
  blocks: U32LE,
  uniaddr: U32LE,
  reserved: FixedArray(U8, 56),
}) {}

// In both inodes, `u` is the first data block, the chunk format or the device
// number, by the file's type and layout.
export class InodeCompact extends Struct({
  format: U16LE,
  xattr_icount: U16LE,
  mode: U16LE,
  nlink: U16LE,
  size: U32LE,
  mtime: U32LE,
  u: U32LE,
  ino: U32LE,
  uid: U16LE,
  gid: U16LE,
  reserved: U32LE,
}) {}

export class InodeExtended extends Struct({
  format: U16LE,
  xattr_icount: U16LE,
  mode: U16LE,
  reserved: U16LE,
  size: U64LE,
  u: U32LE,
  ino: U32LE,
  uid: U32LE,
  gid: U32LE,
  mtime: I64LE,
  mtime_nsec: U32LE,
  nlink: U32LE,
  reserved2: FixedArray(U8, 16),
}) {}

export class InodeChunkIndex extends Struct({
  startblk_hi: U16LE,
  device_id: U16LE,
  startblk_lo: U32LE,
}) {}

export class Dirent extends Struct({
  nid: U64LE,
  nameoff: U16LE,
  file_type: U8,
  reserved: U8,
}) {}

export class XattrIbodyHeader extends Struct({
  name_filter: U32LE,
  shared_count: U8,
  reserved: FixedArray(U8, 7),
}) {}

/** The name's suffix and the value follow it, padded to 4 bytes. */
export class XattrEntry extends Struct({
  name_len: U8,
  name_index: U8,
  value_size: U16LE,
}) {}

export const S_IFMT = 0o170000;
export const S_IFSOCK = 0o140000;
export const S_IFLNK = 0o120000;
export const S_IFREG = 0o100000;
export const S_IFBLK = 0o060000;
export const S_IFDIR = 0o040000;
export const S_IFCHR = 0o020000;
export const S_IFIFO = 0o010000;

/** The EROFS_FT_* directory entry type of a file mode. */
export function file_type(mode: number): number {
  switch (mode & S_IFMT) {
    case S_IFREG:
      return 1;
    case S_IFDIR:
      return 2;
    case S_IFCHR:
      return 3;
    case S_IFBLK:
      return 4;
    case S_IFIFO:
      return 5;
    case S_IFSOCK:
      return 6;
    case S_IFLNK:
      return 7;
    default:
      return 0;
  }
}

// The short xattr name prefixes, by e_name_index. Indexes 2 and 3 are whole
// names (POSIX ACLs) with an empty suffix.
export const XATTR_PREFIXES: Readonly<Record<number, string>> = {
  1: "user.",
  2: "system.posix_acl_access",
  3: "system.posix_acl_default",
  4: "trusted.",
  5: "lustre.",
  6: "security.",
};

/** The overlayfs markers that the reader reports as whiteouts and opaque directories. */
export const OVERLAY_XATTRS: ReadonlySet<string> = new Set([
  "trusted.overlay.opaque",
  "user.overlay.opaque",
  "trusted.overlay.whiteout",
  "user.overlay.whiteout",
  "trusted.overlay.whiteouts",
  "user.overlay.whiteouts",
]);

/** Splits a full xattr name into its shortest on-disk form: a name index and a suffix. */
export function split_xattr_name(name: string): [index: number, suffix: Uint8Array] {
  let best: [number, string] | undefined;
  for (const [index, prefix] of Object.entries(XATTR_PREFIXES)) {
    if (name.startsWith(prefix) && (!best || name.length - prefix.length < best[1].length)) {
      best = [Number(index), name.slice(prefix.length)];
    }
  }
  if (!best) throw new TypeError(`xattr ${JSON.stringify(name)} has no EROFS name prefix`);
  return [best[0], encoder.encode(best[1])];
}

/** The encoded size of an inode's xattr body holding `xattrs`, or 0 when there are none. */
export function xattr_ibody_size(xattrs: readonly (readonly [Uint8Array, Uint8Array])[]): number {
  if (xattrs.length === 0) return 0;
  let size = XattrIbodyHeader.size;
  for (const [suffix, value] of xattrs)
    size += round_up(XattrEntry.size + suffix.length + value.length, 4);
  return size;
}

// CRC32C, reflected, as erofs-utils computes it: no final inversion.
const CRC32C_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0x82f63b78 : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32c(crc: number, data: Uint8Array): number {
  for (let i = 0; i < data.length; i++) crc = CRC32C_TABLE[(crc ^ data[i]!) & 0xff]! ^ (crc >>> 8);
  return crc >>> 0;
}

/** The superblock checksum of the image whose first block is `head`. */
export function superblock_checksum(head: Uint8Array, block_size: number): number {
  const length = block_size > SUPER_OFFSET ? block_size - SUPER_OFFSET : block_size;
  const block = head.slice(SUPER_OFFSET, SUPER_OFFSET + length);
  new SuperBlock(block).checksum = 0;
  return crc32c(0xffffffff, block);
}

/** A 64-bit size or inode number as a number. */
export function to_number(n: bigint): number {
  if (n > BigInt(Number.MAX_SAFE_INTEGER))
    throw new RangeError(`64-bit value ${n} is out of range`);
  return Number(n);
}

export const round_up = (n: number, to: number) => Math.ceil(n / to) * to;

export const encoder = new TextEncoder();
export const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** Orders byte strings the way EROFS directories do. */
export function compare_bytes(a: Uint8Array, b: Uint8Array): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return a.length - b.length;
}

/** Checks a block size and returns its log2. */
export function block_bits(block_size: number): number {
  const bits = Math.log2(block_size);
  if (!Number.isInteger(bits) || bits < 9 || bits > 16) {
    throw new RangeError(`block size must be a power of two from 512 to 65536, got ${block_size}`);
  }
  return bits;
}
