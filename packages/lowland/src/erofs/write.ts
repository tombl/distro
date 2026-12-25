// SPDX-License-Identifier: MIT

// An EROFS writer. It lays out a directory tree as a standard, uncompressed
// EROFS image, deterministically: the same tree and options give the same
// bytes. Inodes are numbered breadth-first, entries are sorted by name bytes,
// the uuid and build time are zero, and compact inodes are used where they
// fit, never 48-bit or NLINK_1 layouts, so older kernels read the result.
//
// File data is either supplied, as bytes or a Blob that becomes part of the
// image, or already lies in another segment of the disk the image will be
// read from. Segments follow the image on that disk and are listed in the
// device table, at the block address where each begins ("uniaddr", formerly
// mapped_blkaddr). Every block address in the image is then an address on
// the one disk: when the kernel mounts an image with a device table and no
// device= options ("flatdev"), it reads device-0 addresses from the disk
// as they are. So files point at their bytes where they lie: a contiguous
// file is FLAT_PLAIN, and anything else is a block map.

import {
  CHUNK_BASED,
  COMPAT_MTIME,
  COMPAT_SB_CHKSUM,
  DEVT_SLOT_SIZE,
  DIRENT_SIZE,
  FLAT_INLINE,
  FLAT_PLAIN,
  INCOMPAT_CHUNKED_FILE,
  INCOMPAT_DEVICE_TABLE,
  INODE_COMPACT_SIZE,
  INODE_EXTENDED_SIZE,
  NAME_LEN,
  NULL_ADDR,
  S_IFBLK,
  S_IFCHR,
  S_IFDIR,
  S_IFIFO,
  S_IFLNK,
  S_IFREG,
  S_IFSOCK,
  SUPER_MAGIC,
  SUPER_OFFSET,
  SUPER_SIZE,
  XATTR_IBODY_HEADER_SIZE,
  block_bits,
  compare_bytes,
  encoder,
  file_type,
  round_up,
  split_xattr_name,
  superblock_checksum,
  view,
  xattr_ibody_size,
} from "./format.ts";

/** A directory's entries by name, as a `Map` or a plain object. */
export type TreeEntries<Node> = ReadonlyMap<string, Node> | Readonly<Record<string, Node>>;

/** A directory for {@link packTree}. */
export interface PackDirectory {
  type: "directory";
  /** Permission bits. Defaults to `0o755`. */
  mode?: number;
  /** Hides the same directory in the layers below this one when images are merged. */
  opaque?: boolean;
  entries: TreeEntries<PackNode>;
}

/** A regular file for {@link packTree}, with its contents. */
export interface PackFile {
  type: "file";
  /** Permission bits. Defaults to `0o644`. */
  mode?: number;
  data: Uint8Array | Blob;
}

/** A symbolic link. */
export interface TreeSymlink {
  type: "symlink";
  target: string;
}

/** Deletes the same path in the layers below this one when images are merged. */
export interface TreeWhiteout {
  type: "whiteout";
}

/** An entry of a tree for {@link packTree}. The same `PackFile` at two paths is a hard link. */
export type PackNode = PackDirectory | PackFile | TreeSymlink | TreeWhiteout;

/** Ownership, times and xattrs. Everything defaults to root, time 0, and none. */
export interface MountAttributes {
  /** Permission bits. Defaults to `0o755` for directories, `0o777` for links and `0o644` otherwise. */
  mode?: number;
  uid?: number;
  gid?: number;
  /** Seconds since the epoch. */
  mtime?: number;
  /** Extended attributes by full name, such as `security.capability`. */
  xattrs?: Readonly<Record<string, Uint8Array>>;
}

/**
 * A run of a file's bytes in a segment: `length` bytes at byte `offset` of
 * segment `segment`. A null `offset` is a hole of zeros. `offset` must be a
 * multiple of the block size, and so must `length` unless the extent is the
 * file's last. `length` defaults to the rest of the file.
 */
export interface MountExtent {
  segment: number;
  offset: number | null;
  length?: number;
}

/** A directory for {@link mountImage}. */
export interface MountDirectory extends MountAttributes {
  type: "directory";
  entries: TreeEntries<MountNode>;
}

/**
 * A regular file for {@link mountImage}: its bytes are `extents`, then
 * `tail`, a final partial block that is not block-aligned anywhere, which
 * is stored in the metadata.
 */
export interface MountFile extends MountAttributes {
  type: "file";
  size: number;
  extents: readonly MountExtent[];
  tail?: Uint8Array;
}

/** A symbolic link for {@link mountImage}. */
export interface MountSymlink extends MountAttributes, TreeSymlink {}

/** A device node, named pipe or socket for {@link mountImage}. */
export interface MountSpecial extends MountAttributes {
  type: "char-device" | "block-device" | "fifo" | "socket";
  /** The device number in the kernel's new_encode_dev() form. */
  rdev?: number;
}

/** An entry of a tree for {@link mountImage}. The same `MountFile` at two paths is a hard link. */
export type MountNode = MountDirectory | MountFile | MountSymlink | MountSpecial;

/** Options for {@link mountImage}. */
export interface MountImageOptions {
  /**
   * The size in bytes of each segment that extents refer to, in disk order.
   * Each is padded with zeros to whole blocks on the disk.
   */
  segments: readonly number[];
  /** Defaults to 4096. */
  blockSize?: number;
  /**
   * Lists the segments in a device table. Defaults to true, the layout the
   * kernel mounts from one disk. Without one, the image is a plain
   * single-device filesystem whose block count covers the whole disk, which
   * tools that cannot read a flat device table, such as erofs-utils 1.9,
   * read correctly from the assembled disk.
   */
  deviceTable?: boolean;
  /** The name of the filesystem, at most 16 bytes. Defaults to none. */
  label?: string;
}

/**
 * The disk {@link mountImage} lays out: `metadata`, then each segment at its
 * offset. Pad each segment with zeroes to the indicated length.
 */
export interface MountedImage {
  /** The EROFS image that describes the disk, a whole number of blocks. */
  metadata: Uint8Array;
  /** Where each segment begins on the disk and its padded length, in bytes. */
  segments: { offset: number; length: number }[];
  /** The disk's size in bytes. */
  size: number;
}

/** Options for {@link packTree}. */
export interface PackTreeOptions {
  /** Defaults to 4096. */
  blockSize?: number;
}

type Kind = "dir" | "file" | "symlink" | "chr" | "blk" | "fifo" | "sock";

interface Run {
  device: number;
  block: number | null;
  lblk: number;
  count: number;
}

/** A tree entry, normalized for the writer. */
interface Node {
  kind: Kind;
  mode: number;
  uid: number;
  gid: number;
  mtime: number;
  /** Sorted by name index, then suffix. */
  xattrs: [index: number, suffix: Uint8Array, value: Uint8Array][];
  /** Directories: entries sorted by name bytes. */
  entries?: [Uint8Array, Node][];
  size: number;
  /** Files with data elsewhere: block runs, then `tail`. */
  runs?: Run[];
  tail?: Uint8Array;
  /** Files with data to write into the image. */
  data?: Uint8Array | Blob;
  target?: Uint8Array;
  rdev: number;
}

interface WriteOptions {
  block_size: number;
  /** The block count of each extra device, addressed as devices 1 to n. */
  devices: readonly number[];
  device_table: boolean;
  label?: string;
}

interface Image {
  parts: (Uint8Array | Blob)[];
  blocks: number;
  /** The unified start block of each extra device. */
  uniaddr: number[];
}

const MODE_BITS: Record<Kind, number> = {
  dir: S_IFDIR,
  file: S_IFREG,
  symlink: S_IFLNK,
  chr: S_IFCHR,
  blk: S_IFBLK,
  fifo: S_IFIFO,
  sock: S_IFSOCK,
};

const DOT = encoder.encode(".");
const DOT_DOT = encoder.encode("..");

/** Per-inode layout state. */
interface InodeLayout {
  node: Node;
  nid: number;
  ino: number;
  nlink: number;
  parent: InodeLayout | undefined;
  extended: boolean;
  datalayout: number;
  runs: Run[];
  /** The payload after the inode and xattrs: an inline tail. */
  inline?: Uint8Array;
  chunk_bits: number;
  chunk_entries: number;
  dir_blocks?: (readonly [Uint8Array, InodeLayout | "." | ".."])[][];
  dir_size: number;
}

interface Allocation {
  count: number;
  content: Uint8Array | Blob | (() => Uint8Array);
}

function ctz(n: number) {
  let c = 0;
  while (n % 2 === 0 && c < 31) {
    n /= 2;
    c++;
  }
  return c;
}

function pad_block(b: Uint8Array, bs: number): Uint8Array {
  if (b.length === bs) return b;
  const out = new Uint8Array(bs);
  out.set(b);
  return out;
}

function node_size(node: Node, record: InodeLayout) {
  if (node.kind === "dir") return record.dir_size;
  if (node.kind === "symlink") return node.target!.length;
  return node.size;
}

function write_image(root: Node, options: WriteOptions): Image {
  const bs = options.block_size;
  const blkszbits = block_bits(bs);
  const { devices, device_table } = options;

  // 1. Number the inodes breadth-first from the root. Hard links share a record.
  const records: InodeLayout[] = [];
  const by_node = new Map<Node, InodeLayout>();
  const add = (node: Node, parent: InodeLayout | undefined): InodeLayout => {
    const record: InodeLayout = {
      node,
      nid: 0,
      ino: records.length + 1,
      nlink: 1,
      parent,
      extended: false,
      datalayout: FLAT_PLAIN,
      runs: [],
      chunk_bits: 0,
      chunk_entries: 0,
      dir_size: 0,
    };
    records.push(record);
    by_node.set(node, record);
    return record;
  };
  const root_record = add(root, undefined);
  root_record.parent = root_record;
  for (let i = 0; i < records.length; i++) {
    const record = records[i]!;
    const node = record.node;
    if (node.kind !== "dir") continue;
    const names: [Uint8Array, InodeLayout | "." | ".."][] = [
      [DOT, "."],
      [DOT_DOT, ".."],
    ];
    let subdirectories = 0;
    for (const [name, child] of node.entries!) {
      let child_record = by_node.get(child);
      if (child_record) {
        if (child.kind === "dir") throw new TypeError("a directory cannot be linked twice");
        child_record.nlink++;
      } else child_record = add(child, record);
      if (child.kind === "dir") subdirectories++;
      names.push([name, child_record]);
    }
    record.nlink = 2 + subdirectories;
    names.sort((a, b) => compare_bytes(a[0], b[0]));
    // Pack the entries into blocks.
    const blocks: (typeof names)[] = [];
    let current: typeof names = [];
    let used = 0;
    for (const entry of names) {
      const need = DIRENT_SIZE + entry[0].length;
      if (used + need > bs) {
        blocks.push(current);
        current = [];
        used = 0;
      }
      current.push(entry);
      used += need;
    }
    blocks.push(current);
    record.dir_blocks = blocks;
    record.dir_size = (blocks.length - 1) * bs + used;
  }

  // 2. Lay out the inodes in the metadata area and allocate the data area.
  const allocations: Allocation[] = [];
  let data_blocks = 0;
  const allocate = (count: number, content: Allocation["content"]): number => {
    const block = data_blocks;
    allocations.push({ count, content });
    data_blocks += count;
    return block;
  };
  const devt_offset = SUPER_OFFSET + SUPER_SIZE;
  let pos = round_up(devt_offset + (device_table ? devices.length : 0) * DEVT_SLOT_SIZE, 32);
  let chunked = false;

  // Places an inode of `fixed` bytes (the inode and its xattrs) followed by
  // `inline` bytes that must not cross a block. Returns false if they can't fit.
  const place = (
    record: InodeLayout,
    fixed: number,
    inline: number,
    must_fit: boolean,
  ): boolean => {
    if (must_fit) {
      if (fixed + inline > bs) return false;
      if ((pos % bs) + fixed + inline > bs) pos = round_up(pos, bs);
    } else if (fixed <= bs && (pos % bs) + fixed > bs) pos = round_up(pos, bs);
    record.nid = pos / 32;
    pos += round_up(fixed + inline, 32);
    return true;
  };

  for (const record of records) {
    const node = record.node;
    const size = node_size(node, record);
    record.extended =
      size > 0xffffffff ||
      node.uid > 0xffff ||
      node.gid > 0xffff ||
      record.nlink > 0xffff ||
      node.mtime < 0 ||
      node.mtime > 0xffffffff;
    const fixed =
      (record.extended ? INODE_EXTENDED_SIZE : INODE_COMPACT_SIZE) +
      xattr_ibody_size(xattr_pairs(node));

    // Data that may go inline (a tail), and data already placed (runs).
    let tail: Uint8Array | undefined;
    let tail_length = 0;
    let runs: Run[] = [];
    if (node.kind === "dir") {
      tail_length = record.dir_size % bs;
      const full = Math.floor(record.dir_size / bs);
      if (full) {
        const block = allocate(full, () => dirent_blocks(record, full));
        runs = [{ device: 0, block, lblk: 0, count: full }];
      }
    } else if (node.kind === "symlink") {
      tail = node.target!;
      tail_length = tail.length;
    } else if (node.kind === "file") {
      if (node.data) {
        const count = Math.ceil(node.size / bs);
        if (count) runs = [{ device: 0, block: allocate(count, node.data), lblk: 0, count }];
      } else {
        runs = node.runs!;
        tail = node.tail;
        tail_length = tail?.length ?? 0;
      }
    }

    const contiguous = runs.length === 0 || (runs.length === 1 && runs[0]!.block !== null);
    if (tail_length && contiguous && place(record, fixed, tail_length, true)) {
      record.datalayout = FLAT_INLINE;
      record.runs = runs;
      // Directory tails are filled in once every nid is known.
      record.inline = tail ?? new Uint8Array(tail_length);
      continue;
    }
    if (tail_length) {
      // The tail does not fit inline: it gets a block of its own.
      const t = tail;
      const content = t ? pad_block(t, bs) : () => pad_block(dirent_tail(record), bs);
      const lblk = runs.reduce((sum, run) => sum + run.count, 0);
      runs = push_run([...runs], { device: 0, block: allocate(1, content), lblk, count: 1 });
    }
    if (runs.length === 0 || (runs.length === 1 && runs[0]!.block !== null)) {
      record.datalayout = FLAT_PLAIN;
      record.runs = runs;
      place(record, fixed, 0, false);
      continue;
    }
    // Several runs or holes: a block map, with the biggest chunk that keeps
    // every chunk inside one run.
    const total = runs.reduce((sum, run) => sum + run.count, 0);
    let bits = Math.min(30 - blkszbits, Math.ceil(Math.log2(Math.max(total, 1))));
    for (const run of runs) if (run.lblk) bits = Math.min(bits, ctz(run.lblk));
    record.datalayout = CHUNK_BASED;
    record.runs = runs;
    record.chunk_bits = bits;
    record.chunk_entries = Math.ceil(total / 2 ** bits);
    chunked = true;
    // The block map follows the inode and xattrs, which are 4-byte aligned.
    place(record, fixed, 4 * record.chunk_entries, false);
  }

  const meta_blocks = Math.ceil(pos / bs);
  const blocks = meta_blocks + data_blocks;
  const uniaddr: number[] = [];
  let next = blocks;
  for (const count of devices) {
    uniaddr.push(next);
    next += count;
  }
  if (next > 0xffffffff) throw new RangeError("the disk is too large for 32-bit block addresses");
  if (root_record.nid > 0xffff) throw new RangeError("the root inode does not fit in 16 bits");

  const resolve = (device: number, block: number) => {
    if (device === 0) return meta_blocks + block;
    return uniaddr[device - 1]! + block;
  };

  // 3. Serialize the metadata area.
  const meta = new Uint8Array(meta_blocks * bs);
  const mv = view(meta);
  for (const record of records) write_inode(record);

  function write_inode(record: InodeLayout) {
    const node = record.node;
    const off = record.nid * 32;
    const size = node_size(node, record);
    const xattrs = xattr_pairs(node);
    const xattr_size = xattr_ibody_size(xattrs);
    let union = 0;
    if (node.kind === "chr" || node.kind === "blk") union = node.rdev;
    else if (node.kind === "dir" || node.kind === "file" || node.kind === "symlink") {
      if (record.datalayout === CHUNK_BASED) union = record.chunk_bits;
      else if (record.runs.length) union = resolve(record.runs[0]!.device, record.runs[0]!.block!);
      else union = NULL_ADDR;
    }
    mv.setUint16(off + 0, (record.extended ? 1 : 0) | (record.datalayout << 1), true);
    mv.setUint16(off + 2, xattr_size ? (xattr_size - XATTR_IBODY_HEADER_SIZE) / 4 + 1 : 0, true);
    mv.setUint16(off + 4, MODE_BITS[node.kind] | (node.mode & 0o7777), true);
    mv.setUint32(off + 16, union >>> 0, true);
    mv.setUint32(off + 20, record.ino, true);
    if (record.extended) {
      mv.setBigUint64(off + 8, BigInt(size), true);
      mv.setUint32(off + 24, node.uid, true);
      mv.setUint32(off + 28, node.gid, true);
      mv.setBigInt64(off + 32, BigInt(node.mtime), true);
      mv.setUint32(off + 44, record.nlink, true);
    } else {
      mv.setUint16(off + 6, record.nlink, true);
      mv.setUint32(off + 8, size, true);
      mv.setUint32(off + 12, node.mtime, true);
      mv.setUint16(off + 24, node.uid, true);
      mv.setUint16(off + 26, node.gid, true);
    }
    let p = off + (record.extended ? INODE_EXTENDED_SIZE : INODE_COMPACT_SIZE);
    if (xattr_size) {
      // h_name_filter stays 0: the xattr filter feature is off.
      p += XATTR_IBODY_HEADER_SIZE;
      for (const [index, suffix, value] of node.xattrs) {
        meta[p] = suffix.length;
        meta[p + 1] = index;
        mv.setUint16(p + 2, value.length, true);
        meta.set(suffix, p + 4);
        meta.set(value, p + 4 + suffix.length);
        p += round_up(4 + suffix.length + value.length, 4);
      }
    }
    if (record.datalayout === FLAT_INLINE) meta.set(record.inline!, p);
    else if (record.datalayout === CHUNK_BASED) {
      const per = 2 ** record.chunk_bits;
      for (let i = 0; i < record.chunk_entries; i++) {
        const lblk = i * per;
        const run = record.runs.find((r) => lblk >= r.lblk && lblk < r.lblk + r.count)!;
        const address =
          run.block === null ? NULL_ADDR : resolve(run.device, run.block + lblk - run.lblk);
        mv.setUint32(p + 4 * i, address >>> 0, true);
      }
    }
  }

  function dirent_block(record: InodeLayout, index: number, length: number): Uint8Array {
    const names = record.dir_blocks![index]!;
    const out = new Uint8Array(length);
    const v = view(out);
    let nameoff = names.length * DIRENT_SIZE;
    names.forEach(([name, ref], i) => {
      const target = ref === "." ? record : ref === ".." ? record.parent! : ref;
      const d = i * DIRENT_SIZE;
      v.setBigUint64(d, BigInt(target.nid), true);
      v.setUint16(d + 8, nameoff, true);
      out[d + 10] = file_type(MODE_BITS[target.node.kind]);
      out.set(name, nameoff);
      nameoff += name.length;
    });
    return out;
  }
  function dirent_tail(record: InodeLayout) {
    return dirent_block(record, record.dir_blocks!.length - 1, record.dir_size % bs);
  }
  function dirent_blocks(record: InodeLayout, count: number): Uint8Array {
    const out = new Uint8Array(count * bs);
    for (let i = 0; i < count; i++) out.set(dirent_block(record, i, bs), i * bs);
    return out;
  }
  // Fill in the inline directory tails now that every nid is known.
  for (const record of records) {
    if (record.node.kind === "dir" && record.datalayout === FLAT_INLINE) {
      const header =
        (record.extended ? INODE_EXTENDED_SIZE : INODE_COMPACT_SIZE) +
        xattr_ibody_size(xattr_pairs(record.node));
      meta.set(dirent_tail(record), record.nid * 32 + header);
    }
  }

  // The superblock and device table.
  const s = SUPER_OFFSET;
  const extra_devices = device_table ? devices.length : 0;
  mv.setUint32(s + 0, SUPER_MAGIC, true);
  mv.setUint32(s + 8, COMPAT_SB_CHKSUM | COMPAT_MTIME, true);
  meta[s + 12] = blkszbits;
  mv.setUint16(s + 14, root_record.nid, true);
  mv.setBigUint64(s + 16, BigInt(records.length), true);
  const label = encoder.encode(options.label);
  if (label.length > 16) throw new RangeError(`a label has at most 16 bytes: ${options.label}`);
  meta.set(label, s + 64);
  mv.setUint32(s + 36, device_table ? blocks : next, true);
  mv.setUint32(
    s + 80,
    (chunked ? INCOMPAT_CHUNKED_FILE : 0) | (extra_devices ? INCOMPAT_DEVICE_TABLE : 0),
    true,
  );
  mv.setUint16(s + 86, extra_devices, true);
  mv.setUint16(s + 88, extra_devices ? devt_offset / DEVT_SLOT_SIZE : 0, true);
  for (let i = 0; i < extra_devices; i++) {
    const o = devt_offset + i * DEVT_SLOT_SIZE;
    mv.setUint32(o + 64, devices[i]!, true);
    mv.setUint32(o + 68, uniaddr[i]!, true);
  }
  mv.setUint32(s + 4, superblock_checksum(meta, bs), true);

  // 4. The data area, in allocation order.
  const parts: (Uint8Array | Blob)[] = [meta];
  for (const allocation of allocations) {
    const content =
      typeof allocation.content === "function" ? allocation.content() : allocation.content;
    const length = content instanceof Blob ? content.size : content.length;
    parts.push(content);
    const pad = allocation.count * bs - length;
    if (pad) parts.push(new Uint8Array(pad));
  }
  return { parts, blocks, uniaddr };
}

function xattr_pairs(node: Node): [Uint8Array, Uint8Array][] {
  return node.xattrs.map(([, suffix, value]) => [suffix, value]);
}

function push_run(runs: Run[], run: Run): Run[] {
  const last = runs.at(-1);
  if (
    last &&
    last.device === run.device &&
    (last.block === null ? run.block === null : run.block === last.block + last.count)
  ) {
    runs[runs.length - 1] = { ...last, count: last.count + run.count };
  } else runs.push(run);
  return runs;
}

function entries_of<N>(entries: TreeEntries<N>): [string, N][] {
  return entries instanceof Map ? [...entries] : Object.entries(entries as Record<string, N>);
}

function encode_name(name: string): Uint8Array {
  const bytes = encoder.encode(name);
  if (
    !bytes.length ||
    bytes.length > NAME_LEN ||
    name === "." ||
    name === ".." ||
    name.includes("/") ||
    name.includes("\0")
  ) {
    throw new TypeError(`invalid file name ${JSON.stringify(name)}`);
  }
  return bytes;
}

function encode_target(target: string): Uint8Array {
  const bytes = encoder.encode(target);
  if (!bytes.length || bytes.length > 4095) {
    throw new TypeError(`symbolic link targets must be 1 to 4095 bytes: ${JSON.stringify(target)}`);
  }
  return bytes;
}

function encode_xattrs(xattrs: Readonly<Record<string, Uint8Array>> | undefined): Node["xattrs"] {
  const out: Node["xattrs"] = [];
  for (const [name, value] of Object.entries(xattrs ?? {})) {
    const [index, suffix] = split_xattr_name(name);
    if (suffix.length > 255 || value.length > 0xffff)
      throw new RangeError(`xattr ${name} is too large`);
    out.push([index, suffix, value]);
  }
  // An inode counts them in four-byte units, in 16 bits.
  const size = xattr_ibody_size(out.map(([, suffix, value]) => [suffix, value]));
  if ((size - XATTR_IBODY_HEADER_SIZE) / 4 + 1 > 0xffff)
    throw new RangeError(`one file's xattrs are too large: ${size} bytes`);
  return out.sort((a, b) => a[0] - b[0] || compare_bytes(a[1], b[1]));
}

function check_mode(mode: number) {
  if (!Number.isInteger(mode) || mode < 0 || mode > 0o7777) {
    throw new TypeError(`mode must be permission bits from 0 to 0o7777, got ${mode}`);
  }
  return mode;
}

function check_mtime(mtime: number) {
  if (!Number.isSafeInteger(mtime)) throw new RangeError(`bad mtime ${mtime}`);
  return mtime;
}

function check_id(what: string, value: number, max: number) {
  if (!Number.isInteger(value) || value < 0 || value > max)
    throw new RangeError(`bad ${what} ${value}`);
  return value;
}

/** Converts a public tree, keeping shared nodes shared, which makes them hard links. */
function convert<T extends object>(
  root: T,
  leaf: (node: T) => Node,
  entries: (node: T) => [string, T][] | undefined,
  attributes: (node: T) => Omit<Node, "kind" | "size" | "rdev">,
): Node {
  const seen = new Map<T, Node>();
  const visit = (node: T): Node => {
    const existing = seen.get(node);
    if (existing) return existing;
    const children = entries(node);
    let result: Node;
    if (children) {
      const sorted = children
        .map(([name, child]) => [encode_name(name), child] as const)
        .sort((a, b) => compare_bytes(a[0], b[0]));
      result = { kind: "dir", size: 0, rdev: 0, ...attributes(node), entries: [] };
      seen.set(node, result);
      for (const [name, child] of sorted) result.entries!.push([name, visit(child)]);
    } else {
      result = leaf(node);
      seen.set(node, result);
    }
    return result;
  };
  return visit(root);
}

/**
 * Writes a reproducible EROFS layer from a directory tree whose files
 * supply their bytes. The same tree gives the same bytes.
 *
 * Every entry is owned by root with time 0 and has no xattrs, except an
 * opaque directory's overlay marker. Entries are sorted by name bytes, and
 * file data is FLAT_PLAIN, block-aligned and never stored inline, so
 * {@link mountImage} and {@link mergeImages} can point at every file's
 * bytes where they lie in the layer. Whiteouts are 0/0 character devices.
 * Blob contents are not read: they become parts of the returned Blob.
 *
 * @example Pack a layer with a program and a link to it
 * ```ts
 * const layer = packTree({
 *   type: "directory",
 *   entries: {
 *     bin: {
 *       type: "directory",
 *       entries: {
 *         hello: { type: "file", mode: 0o755, data: program },
 *         hi: { type: "symlink", target: "hello" },
 *       },
 *     },
 *   },
 * });
 * ```
 */
export function packTree(root: PackDirectory, options: PackTreeOptions = {}): Blob {
  const block_size = options.blockSize ?? 4096;
  const opaque = { index: 4, suffix: encoder.encode("overlay.opaque"), value: encoder.encode("y") };
  const tree = convert<PackNode>(
    root,
    (node): Node => {
      const base = { uid: 0, gid: 0, mtime: 0, xattrs: [], size: 0, rdev: 0 };
      switch (node.type) {
        case "file": {
          const size = node.data instanceof Blob ? node.data.size : node.data.byteLength;
          return {
            ...base,
            kind: "file",
            mode: check_mode(node.mode ?? 0o644),
            size,
            data: node.data,
          };
        }
        case "symlink":
          return { ...base, kind: "symlink", mode: 0o777, target: encode_target(node.target) };
        case "whiteout":
          return { ...base, kind: "chr", mode: 0 };
        default:
          throw new TypeError(
            `unknown entry type ${JSON.stringify((node as { type: unknown }).type)}`,
          );
      }
    },
    (node) => (node.type === "directory" ? entries_of(node.entries) : undefined),
    (node) => {
      const directory = node as PackDirectory;
      return {
        mode: check_mode(directory.mode ?? 0o755),
        uid: 0,
        gid: 0,
        mtime: 0,
        xattrs: directory.opaque ? [[opaque.index, opaque.suffix, opaque.value]] : [],
      };
    },
  );
  if (tree.kind !== "dir") throw new TypeError("the root of a tree must be a directory");
  const image = write_image(tree, { block_size, devices: [], device_table: false });
  return new Blob(image.parts as BlobPart[]);
}

/**
 * Writes the EROFS metadata for a one-disk image whose file data lies in
 * external segments: the disk is `[metadata | segment 0 | segment 1 | …]`,
 * each part padded to whole blocks. The metadata lists the segments in its
 * device table, and every file points at its bytes where they lie, so the
 * guest kernel mounts the disk as one EROFS filesystem without copying any
 * file data. Only `tail` bytes, symlink targets and directories are stored
 * in the metadata. The same tree and options give the same bytes.
 *
 * Segments can be anything: EROFS layers, whose file locations
 * {@link readImage} reports, raw files, or both.
 *
 * @example Mount two raw files as one directory
 * ```ts
 * const disk = mountImage(
 *   {
 *     type: "directory",
 *     entries: {
 *       "a.bin": { type: "file", size: a.size, extents: [{ segment: 0, offset: 0 }] },
 *       "b.bin": { type: "file", size: b.size, extents: [{ segment: 1, offset: 0 }] },
 *     },
 *   },
 *   { segments: [a.size, b.size] },
 * );
 * const parts = [a, b].flatMap((blob, i) => [
 *   blob, new Uint8Array(disk.segments[i].length - blob.size),
 * ]);
 * const storage = blobStorage(new Blob([disk.metadata, ...parts]));
 * ```
 */
export function mountImage(root: MountDirectory, options: MountImageOptions): MountedImage {
  const bs = options.blockSize ?? 4096;
  block_bits(bs);
  const segment_sizes = options.segments;
  for (const size of segment_sizes) {
    if (!Number.isSafeInteger(size) || size < 0) throw new RangeError(`bad segment size ${size}`);
  }
  const attributes = (node: MountNode, default_mode: number) => ({
    mode: check_mode(node.mode ?? default_mode),
    uid: check_id("uid", node.uid ?? 0, 0xffffffff),
    gid: check_id("gid", node.gid ?? 0, 0xffffffff),
    mtime: check_mtime(node.mtime ?? 0),
    xattrs: encode_xattrs(node.xattrs),
  });
  const tree = convert<MountNode>(
    root,
    (node): Node => {
      switch (node.type) {
        case "file":
          return {
            ...attributes(node, 0o644),
            kind: "file",
            rdev: 0,
            ...file_runs(node, bs, segment_sizes),
          };
        case "symlink":
          return {
            ...attributes(node, 0o777),
            kind: "symlink",
            size: 0,
            rdev: 0,
            target: encode_target(node.target),
          };
        case "char-device":
        case "block-device":
        case "fifo":
        case "socket": {
          const kind = (
            { "char-device": "chr", "block-device": "blk", fifo: "fifo", socket: "sock" } as const
          )[node.type];
          return {
            ...attributes(node, 0o644),
            kind,
            size: 0,
            rdev: check_id("rdev", node.rdev ?? 0, 0xffffffff),
          };
        }
        default:
          throw new TypeError(
            `unknown entry type ${JSON.stringify((node as { type: unknown }).type)}`,
          );
      }
    },
    (node) => (node.type === "directory" ? entries_of(node.entries) : undefined),
    (node) => attributes(node, 0o755),
  );
  if (tree.kind !== "dir") throw new TypeError("the root of a tree must be a directory");
  const devices = segment_sizes.map((size) => Math.ceil(size / bs));
  const image = write_image(tree, {
    block_size: bs,
    devices,
    device_table: options.deviceTable ?? true,
    label: options.label,
  });
  const metadata = new Uint8Array(image.blocks * bs);
  let at = 0;
  for (const part of image.parts) {
    metadata.set(part as Uint8Array, at);
    at += (part as Uint8Array).length;
  }
  return {
    metadata,
    segments: devices.map((count, i) => ({ offset: image.uniaddr[i]! * bs, length: count * bs })),
    size: (image.blocks + devices.reduce((sum, count) => sum + count, 0)) * bs,
  };
}

/** Converts a file's extents into block runs, checking them against its size and the segments. */
function file_runs(
  file: MountFile,
  bs: number,
  segments: readonly number[],
): Pick<Node, "size" | "runs" | "tail"> {
  const { size } = file;
  if (!Number.isSafeInteger(size) || size < 0) throw new RangeError(`bad file size ${size}`);
  const tail = file.tail?.length ? file.tail : undefined;
  if (tail && tail.length !== size % bs) {
    throw new RangeError(`a file's tail must be its last ${size % bs} bytes, got ${tail.length}`);
  }
  let left = size - (tail?.length ?? 0);
  const runs: Run[] = [];
  let lblk = 0;
  for (const extent of file.extents) {
    if (left === 0) throw new RangeError(`a file of ${size} bytes has extents past its end`);
    const length = extent.length ?? left;
    if (!Number.isSafeInteger(length) || length <= 0 || length > left) {
      throw new RangeError(`bad extent length ${length} with ${left} bytes of the file left`);
    }
    if (length < left && length % bs) {
      throw new RangeError(`only a file's last extent may be a partial block, got ${length} bytes`);
    }
    const count = Math.ceil(length / bs);
    let block: number | null = null;
    if (extent.offset !== null) {
      const segment_size = segments[extent.segment];
      if (segment_size === undefined)
        throw new RangeError(`extent refers to missing segment ${extent.segment}`);
      if (!Number.isSafeInteger(extent.offset) || extent.offset < 0 || extent.offset % bs) {
        throw new RangeError(`extent offsets must be multiples of ${bs}, got ${extent.offset}`);
      }
      if (extent.offset + length > segment_size) {
        throw new RangeError(
          `extent [${extent.offset}, +${length}) is past the end of segment ${extent.segment}`,
        );
      }
      block = extent.offset / bs;
    }
    push_run(runs, { device: extent.offset === null ? 0 : extent.segment + 1, block, lblk, count });
    lblk += count;
    left -= length;
  }
  if (left)
    throw new RangeError(`a file's extents and tail cover ${size - left} of its ${size} bytes`);
  return { size, runs, tail };
}
