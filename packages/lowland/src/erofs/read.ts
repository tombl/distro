// SPDX-License-Identifier: MIT

// An EROFS reader for uncompressed images: the superblock, compact and
// extended inodes, directories, symlinks, special files, xattrs, and where
// the data of FLAT_PLAIN, FLAT_INLINE and CHUNK_BASED files lies. All I/O
// goes through one async read callback.

import {
  CHUNK_BASED,
  CHUNK_FORMAT_48BIT,
  CHUNK_FORMAT_BLKBITS_MASK,
  CHUNK_FORMAT_INDEXES,
  COMPAT_PLAIN_XATTR_PFX,
  COMPAT_SB_CHKSUM,
  COMPRESSED_COMPACT,
  COMPRESSED_FULL,
  DEVT_SLOT_SIZE,
  DIRENT_SIZE,
  FLAT_INLINE,
  FLAT_PLAIN,
  INCOMPAT_48BIT,
  INCOMPAT_COMPR_CFGS,
  INCOMPAT_DEVICE_TABLE,
  INCOMPAT_FRAGMENTS,
  INCOMPAT_KNOWN,
  INCOMPAT_LZ4_0PADDING,
  INCOMPAT_METABOX,
  INCOMPAT_ZTAILPACKING,
  INODE_COMPACT_SIZE,
  INODE_EXTENDED_SIZE,
  NULL_ADDR,
  OVERLAY_XATTRS,
  S_IFBLK,
  S_IFCHR,
  S_IFDIR,
  S_IFIFO,
  S_IFLNK,
  S_IFMT,
  S_IFREG,
  S_IFSOCK,
  SUPER_MAGIC,
  SUPER_OFFSET,
  XATTR_IBODY_HEADER_SIZE,
  XATTR_PREFIXES,
  decoder,
  s64,
  superblock_checksum,
  u64,
  view,
} from "./format.ts";

/**
 * Reads `length` bytes at `offset` of an image. Bytes past the end of the
 * image may be zeros or missing.
 */
export type ReadAt = (offset: number, length: number) => Promise<Uint8Array>;

/**
 * Where a piece of a file's data lies in its image: `length` bytes at byte
 * `offset`, or a hole of zeros when `offset` is null.
 */
export interface ImageRange {
  offset: number | null;
  length: number;
}

/** What every entry of an image has. */
export interface ImageEntryBase {
  /** The absolute path, such as `"/"` or `"/usr/bin/env"`. */
  path: string;
  /** The inode number on disk. Entries that share one are hard links. */
  inode: number;
  /** Permission bits, such as `0o755`. */
  mode: number;
  uid: number;
  gid: number;
  /** Seconds since the epoch. */
  mtime: number;
  /** Extended attributes by full name, without the overlay markers that `type` and `opaque` report. */
  xattrs: Readonly<Record<string, Uint8Array>>;
}

/**
 * One entry of an image, as {@link readImage} found it. An overlayfs
 * whiteout, a 0/0 character device or an empty file marked with an
 * `overlay.whiteout` xattr, is reported as a whiteout.
 */
export type ImageEntry = ImageEntryBase &
  (
    | {
        type: "directory";
        /** Marked opaque with an `overlay.opaque` xattr: it hides the layers below it. */
        opaque: boolean;
      }
    | {
        type: "file";
        size: number;
        /** The file's bytes in order: their lengths add up to `size`. */
        data: ImageRange[];
      }
    | { type: "symlink"; target: string }
    | { type: "whiteout" }
    | {
        type: "char-device" | "block-device";
        /** The device number in the kernel's new_encode_dev() form. */
        rdev: number;
      }
    | { type: "fifo" | "socket" }
  );

/** An image's geometry and its entries, read by {@link readImage}. */
export interface ImageListing {
  blockSize: number;
  /**
   * The size in bytes of the disk the image addresses: its superblock's
   * block count, or, with a device table, through the end of the last
   * device it lists, such as the whole disk of {@link mountImage}.
   */
  size: number;
  /** Every entry, parents before children and siblings in name order. */
  entries: ImageEntry[];
}

interface Superblock {
  block_size: number;
  feature_compat: number;
  feature_incompat: number;
  root_nid: number;
  epoch: number;
  blocks: number;
  /** Through the end of the last device in the unified address space. */
  disk_blocks: number;
  meta_blkaddr: number;
  xattr_blkaddr: number;
  extra_devices: number;
  devt_slotoff: number;
  xattr_prefix_count: number;
  xattr_prefix_start: number;
  packed_nid: number;
}

interface Inode {
  nid: number;
  /** The byte offset of the inode on disk. */
  offset: number;
  /** The inode, its xattrs, and where inline data begins. */
  header_size: number;
  xattr_isize: number;
  datalayout: number;
  mode: number;
  uid: number;
  gid: number;
  size: number;
  mtime: number;
  /** FLAT_* layouts: the first data block, or NULL_ADDR. */
  startblk: number;
  rdev: number;
  chunkformat: number;
}

const CACHE_CHUNK = 64 * 1024;

/** Caches metadata reads in 64 KiB chunks. */
class ChunkCache {
  #read: ReadAt;
  #chunks = new Map<number, Promise<Uint8Array>>();

  constructor(read: ReadAt) {
    this.#read = read;
  }

  #chunk(index: number): Promise<Uint8Array> {
    let chunk = this.#chunks.get(index);
    if (!chunk) {
      chunk = this.#read(index * CACHE_CHUNK, CACHE_CHUNK);
      this.#chunks.set(index, chunk);
    }
    return chunk;
  }

  async get(offset: number, length: number): Promise<Uint8Array> {
    const out = new Uint8Array(length);
    const first = Math.floor(offset / CACHE_CHUNK);
    const last = Math.floor((offset + length - 1) / CACHE_CHUNK);
    for (let i = first; i <= last; i++) {
      const chunk = await this.#chunk(i);
      const base = i * CACHE_CHUNK;
      const from = Math.max(offset, base);
      const to = Math.min(offset + length, base + CACHE_CHUNK);
      out.set(chunk.subarray(from - base, Math.min(to - base, chunk.length)), from - offset);
    }
    return out;
  }
}

function unsupported(message: string): never {
  throw new TypeError(`unsupported EROFS image: ${message}`);
}

class Reader {
  readonly sb: Superblock;
  readonly #cache: ChunkCache;
  readonly #prefixes: string[] = [];

  constructor(cache: ChunkCache, sb: Superblock) {
    this.#cache = cache;
    this.sb = sb;
  }

  static async open(read: ReadAt): Promise<Reader> {
    const cache = new ChunkCache(read);
    const head = await cache.get(0, 4096);
    const v = view(head);
    const s = SUPER_OFFSET;
    if (v.getUint32(s, true) !== SUPER_MAGIC) throw new TypeError("not an EROFS image: bad magic");
    const blkszbits = v.getUint8(s + 12);
    if (blkszbits < 9 || blkszbits > 16) unsupported(`block size 2^${blkszbits}`);
    const sb: Superblock = {
      block_size: 1 << blkszbits,
      feature_compat: v.getUint32(s + 8, true),
      feature_incompat: v.getUint32(s + 80, true),
      root_nid: v.getUint16(s + 14, true),
      epoch: s64(v, s + 24),
      blocks: v.getUint32(s + 36, true),
      disk_blocks: 0,
      meta_blkaddr: v.getUint32(s + 40, true),
      xattr_blkaddr: v.getUint32(s + 44, true),
      extra_devices: v.getUint16(s + 86, true),
      devt_slotoff: v.getUint16(s + 88, true),
      xattr_prefix_count: v.getUint8(s + 91),
      xattr_prefix_start: v.getUint32(s + 92, true),
      packed_nid: u64(v, s + 96),
    };
    if (sb.feature_compat & COMPAT_SB_CHKSUM) {
      const stored = v.getUint32(s + 4, true);
      // It covers the rest of the first block, which can be over 4 KiB.
      const block = await cache.get(0, Math.max(head.length, sb.block_size));
      const computed = superblock_checksum(block, sb.block_size);
      if (stored !== computed) {
        throw new TypeError(
          `bad EROFS superblock checksum: ${stored.toString(16)}, expected ${computed.toString(16)}`,
        );
      }
    }
    const compressed =
      v.getUint16(s + 84, true) !== 0 ||
      sb.feature_incompat &
        (INCOMPAT_LZ4_0PADDING | INCOMPAT_COMPR_CFGS | INCOMPAT_ZTAILPACKING | INCOMPAT_FRAGMENTS);
    if (compressed) {
      throw new TypeError(
        `compressed EROFS images are not supported (incompatible features 0x${sb.feature_incompat.toString(16)}): ` +
          "build the image uncompressed",
      );
    }
    if (sb.feature_incompat & INCOMPAT_48BIT) unsupported("48-bit layout");
    if (sb.feature_incompat & INCOMPAT_METABOX) unsupported("metabox");
    if (sb.feature_incompat & ~INCOMPAT_KNOWN) {
      unsupported(`unknown incompatible features 0x${sb.feature_incompat.toString(16)}`);
    }
    if (v.getUint8(s + 90)) unsupported(`dirblkbits ${v.getUint8(s + 90)}`);
    if (!(sb.feature_incompat & INCOMPAT_DEVICE_TABLE)) sb.extra_devices = 0;
    sb.disk_blocks = sb.blocks;
    if (sb.extra_devices) {
      const table = view(
        await cache.get(sb.devt_slotoff * DEVT_SLOT_SIZE, sb.extra_devices * DEVT_SLOT_SIZE),
      );
      for (let i = 0; i < sb.extra_devices; i++) {
        const uniaddr = table.getUint32(i * DEVT_SLOT_SIZE + 68, true);
        const blocks = table.getUint32(i * DEVT_SLOT_SIZE + 64, true);
        if (uniaddr) sb.disk_blocks = Math.max(sb.disk_blocks, uniaddr + blocks);
      }
    }

    const reader = new Reader(cache, sb);
    if (sb.xattr_prefix_count) {
      if (sb.packed_nid && !(sb.feature_compat & COMPAT_PLAIN_XATTR_PFX)) {
        unsupported("long xattr prefixes in the packed inode");
      }
      let pos = sb.xattr_prefix_start * 4;
      for (let i = 0; i < sb.xattr_prefix_count; i++) {
        pos = Math.ceil(pos / 4) * 4;
        const length = view(await cache.get(pos, 2)).getUint16(0, true);
        const record = await cache.get(pos + 2, length);
        reader.#prefixes.push(
          (XATTR_PREFIXES[record[0]!] ?? "") + decoder.decode(record.subarray(1)),
        );
        pos += 2 + length;
      }
    }
    return reader;
  }

  async inode(nid: number): Promise<Inode> {
    const { sb } = this;
    const offset = sb.meta_blkaddr * sb.block_size + nid * 32;
    const b = await this.#cache.get(offset, INODE_EXTENDED_SIZE);
    const v = view(b);
    const format = v.getUint16(0, true);
    if (format & ~0x1f) unsupported(`i_format 0x${format.toString(16)} at nid ${nid}`);
    const compact = (format & 1) === 0;
    const datalayout = (format >> 1) & 7;
    if (datalayout === COMPRESSED_FULL || datalayout === COMPRESSED_COMPACT) {
      throw new TypeError(`compressed EROFS images are not supported: nid ${nid} is compressed`);
    }
    if (datalayout > CHUNK_BASED) unsupported(`data layout ${datalayout} at nid ${nid}`);
    const xattr_count = v.getUint16(2, true);
    const xattr_isize = xattr_count ? XATTR_IBODY_HEADER_SIZE + 4 * (xattr_count - 1) : 0;
    const mode = v.getUint16(4, true);
    const union = v.getUint32(16, true);
    const inode: Inode = {
      nid,
      offset,
      header_size: (compact ? INODE_COMPACT_SIZE : INODE_EXTENDED_SIZE) + xattr_isize,
      xattr_isize,
      datalayout,
      mode,
      uid: compact ? v.getUint16(24, true) : v.getUint32(24, true),
      gid: compact ? v.getUint16(26, true) : v.getUint32(28, true),
      size: compact ? v.getUint32(8, true) : u64(v, 8),
      mtime: compact ? sb.epoch + v.getUint32(12, true) : s64(v, 32),
      startblk: NULL_ADDR,
      rdev: 0,
      chunkformat: 0,
    };
    switch (mode & S_IFMT) {
      case S_IFDIR:
      case S_IFREG:
      case S_IFLNK:
        inode.startblk = union;
        if (datalayout === CHUNK_BASED) {
          inode.chunkformat = union & 0xffff;
          if (inode.chunkformat & CHUNK_FORMAT_48BIT) unsupported("48-bit chunk indexes");
        }
        break;
      case S_IFCHR:
      case S_IFBLK:
        inode.rdev = union;
        break;
    }
    return inode;
  }

  /** The inode's data as byte ranges of the image, in order. */
  async ranges(inode: Inode): Promise<ImageRange[]> {
    const bs = this.sb.block_size;
    const ranges: ImageRange[] = [];
    const push = (offset: number | null, length: number) => {
      if (length <= 0) return;
      const last = ranges.at(-1);
      if (
        last &&
        (last.offset === null
          ? offset === null
          : offset !== null && offset === last.offset + last.length && last.length % bs === 0)
      ) {
        last.length += length;
      } else ranges.push({ offset, length });
    };
    const block = (blkaddr: number) => (blkaddr === NULL_ADDR ? null : blkaddr * bs);
    const { size } = inode;
    if (size === 0) return ranges;
    switch (inode.datalayout) {
      case FLAT_PLAIN:
        push(block(inode.startblk), size);
        break;
      case FLAT_INLINE: {
        const full = Math.floor(size / bs) * bs;
        const tail = size - full;
        const offset = inode.offset + inode.header_size;
        if ((offset % bs) + tail > bs) {
          throw new TypeError(`bad EROFS image: inline data crosses a block at nid ${inode.nid}`);
        }
        push(block(inode.startblk), full);
        push(offset, tail);
        break;
      }
      case CHUNK_BASED: {
        const indexes = (inode.chunkformat & CHUNK_FORMAT_INDEXES) !== 0;
        const unit = indexes ? 8 : 4;
        const chunk_bytes = bs * 2 ** (inode.chunkformat & CHUNK_FORMAT_BLKBITS_MASK);
        const chunks = Math.ceil(size / chunk_bytes);
        const start = Math.ceil((inode.offset + inode.header_size) / unit) * unit;
        const table = view(await this.#cache.get(start, chunks * unit));
        for (let i = 0; i < chunks; i++) {
          if (indexes && this.sb.extra_devices && table.getUint16(i * unit + 2, true)) {
            unsupported(`nid ${inode.nid} has data on an extra device`);
          }
          const blkaddr = table.getUint32(i * unit + (indexes ? 4 : 0), true);
          push(block(blkaddr), Math.min(chunk_bytes, size - i * chunk_bytes));
        }
        break;
      }
    }
    return ranges;
  }

  /** Reads the inode's data from the metadata cache: for directories and symlinks. */
  async contents(inode: Inode): Promise<Uint8Array> {
    const out = new Uint8Array(inode.size);
    let at = 0;
    for (const range of await this.ranges(inode)) {
      if (range.offset !== null) out.set(await this.#cache.get(range.offset, range.length), at);
      at += range.length;
    }
    return out;
  }

  async readdir(inode: Inode): Promise<{ name: string; nid: number }[]> {
    const bs = this.sb.block_size;
    const data = await this.contents(inode);
    const v = view(data);
    const out = [];
    const bad = (what: string) => new TypeError(`bad EROFS image: ${what} at nid ${inode.nid}`);
    for (let base = 0; base < inode.size; base += bs) {
      const max = Math.min(bs, inode.size - base);
      const first_nameoff = v.getUint16(base + 8, true);
      if (!first_nameoff || first_nameoff >= bs || first_nameoff % DIRENT_SIZE) {
        throw bad("bad directory block");
      }
      const count = first_nameoff / DIRENT_SIZE;
      for (let i = 0; i < count; i++) {
        const d = base + i * DIRENT_SIZE;
        const nameoff = v.getUint16(d + 8, true);
        let end: number;
        if (i + 1 < count) end = v.getUint16(d + DIRENT_SIZE + 8, true);
        else {
          end = nameoff;
          while (end < max && data[base + end] !== 0) end++;
        }
        if (end <= nameoff || end > max) throw bad("bad directory entry");
        const raw = data.subarray(base + nameoff, base + end);
        let name: string;
        try {
          name = decoder.decode(raw);
        } catch {
          throw new TypeError(
            `EROFS file names must be UTF-8: nid ${inode.nid} has an entry named ${JSON.stringify(String.fromCharCode(...raw))}`,
          );
        }
        if (name === "." || name === "..") continue;
        out.push({ name, nid: u64(v, d) });
      }
    }
    return out;
  }

  async xattrs(inode: Inode): Promise<[string, Uint8Array][]> {
    if (!inode.xattr_isize) return [];
    const { sb } = this;
    const start = inode.header_size - inode.xattr_isize;
    const body = await this.#cache.get(inode.offset + start, inode.xattr_isize);
    const v = view(body);
    const shared = v.getUint8(4);
    const out: [string, Uint8Array][] = [];
    for (let i = 0; i < shared; i++) {
      const id = v.getUint32(XATTR_IBODY_HEADER_SIZE + 4 * i, true);
      const pos = sb.xattr_blkaddr * sb.block_size + id * 4;
      const head = await this.#cache.get(pos, 4);
      const length = 4 + head[0]! + view(head).getUint16(2, true);
      out.push(this.#entry(await this.#cache.get(pos, length), 0)[0]);
    }
    let pos = XATTR_IBODY_HEADER_SIZE + 4 * shared;
    while (pos + 4 <= inode.xattr_isize) {
      const [xattr, size] = this.#entry(body, pos);
      out.push(xattr);
      pos += Math.ceil(size / 4) * 4;
    }
    return out;
  }

  #entry(b: Uint8Array, pos: number): [[string, Uint8Array], number] {
    const v = view(b);
    const name_length = v.getUint8(pos);
    const index = v.getUint8(pos + 1);
    const value_size = v.getUint16(pos + 2, true);
    const suffix = decoder.decode(b.subarray(pos + 4, pos + 4 + name_length));
    const prefix = index & 0x80 ? this.#prefixes[index & 0x7f] : XATTR_PREFIXES[index];
    if (prefix === undefined) throw new TypeError(`bad EROFS image: xattr name index ${index}`);
    const value = b.slice(pos + 4 + name_length, pos + 4 + name_length + value_size);
    return [[prefix + suffix, value], 4 + name_length + value_size];
  }
}

const is_marker = (xattrs: readonly [string, Uint8Array][], kind: string) =>
  xattrs.some(([name]) => name === `trusted.overlay.${kind}` || name === `user.overlay.${kind}`);

/**
 * Reads an uncompressed EROFS image: its geometry and every entry, with
 * where each regular file's bytes lie in the image. Only metadata is read.
 *
 * Inline and block-aligned files, and chunked files, are all supported, so
 * images written by mkfs.erofs without `-z` can be read as well as those
 * written by {@link packTree} and {@link mountImage}. Compressed images are
 * rejected, as are images whose files point into other devices. File names,
 * symlink targets and xattr names must be UTF-8.
 *
 * @example List the files of an image in a `Blob`
 * ```ts
 * const image = await readImage(async (offset, length) =>
 *   new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer()),
 * );
 * for (const entry of image.entries) console.log(entry.type, entry.path);
 * ```
 */
export async function readImage(read: ReadAt): Promise<ImageListing> {
  const reader = await Reader.open(read);
  const { sb } = reader;
  const entries: ImageEntry[] = [];
  const directories = new Set<number>();

  const visit = async (path: string, nid: number): Promise<void> => {
    const inode = await reader.inode(nid);
    const all_xattrs = await reader.xattrs(inode);
    const base: ImageEntryBase = {
      path,
      inode: nid,
      mode: inode.mode & 0o7777,
      uid: inode.uid,
      gid: inode.gid,
      mtime: inode.mtime,
      xattrs: Object.fromEntries(all_xattrs.filter(([name]) => !OVERLAY_XATTRS.has(name))),
    };
    switch (inode.mode & S_IFMT) {
      case S_IFDIR: {
        if (directories.has(nid))
          throw new TypeError(`bad EROFS image: directory nid ${nid} is linked twice`);
        directories.add(nid);
        entries.push({ ...base, type: "directory", opaque: is_opaque(all_xattrs) });
        // Directories are stored in name order already.
        const children = await reader.readdir(inode);
        const prefix = path === "/" ? "/" : `${path}/`;
        for (const child of children) await visit(prefix + child.name, child.nid);
        return;
      }
      case S_IFREG:
        if (inode.size === 0 && is_marker(all_xattrs, "whiteout"))
          entries.push({ ...base, type: "whiteout" });
        else
          entries.push({
            ...base,
            type: "file",
            size: inode.size,
            data: await reader.ranges(inode),
          });
        return;
      case S_IFLNK:
        entries.push({
          ...base,
          type: "symlink",
          target: decoder.decode(await reader.contents(inode)),
        });
        return;
      case S_IFCHR:
        if (inode.rdev === 0) entries.push({ ...base, type: "whiteout" });
        else entries.push({ ...base, type: "char-device", rdev: inode.rdev });
        return;
      case S_IFBLK:
        entries.push({ ...base, type: "block-device", rdev: inode.rdev });
        return;
      case S_IFIFO:
        entries.push({ ...base, type: "fifo" });
        return;
      case S_IFSOCK:
        entries.push({ ...base, type: "socket" });
        return;
      default:
        throw new TypeError(`bad EROFS image: nid ${nid} has mode 0o${inode.mode.toString(8)}`);
    }
  };
  await visit("/", sb.root_nid);
  return { blockSize: sb.block_size, size: sb.disk_blocks * sb.block_size, entries };
}

function is_opaque(xattrs: readonly [string, Uint8Array][]) {
  return xattrs.some(
    ([name, value]) =>
      (name === "trusted.overlay.opaque" || name === "user.overlay.opaque") &&
      value.length === 1 &&
      value[0] === 0x79,
  );
}
