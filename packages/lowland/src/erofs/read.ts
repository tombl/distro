// SPDX-License-Identifier: MIT

// An EROFS reader for uncompressed images: the superblock, compact and
// extended inodes, directories, symlinks, special files, xattrs, and where
// the data of FLAT_PLAIN, FLAT_INLINE and CHUNK_BASED files lies. All I/O
// goes through one async read callback.

import { Reader, U16LE, U32LE } from "../bytes/index.ts";
import {
  CHUNK_BASED,
  CHUNK_FORMAT_48BIT,
  CHUNK_FORMAT_BLKBITS_MASK,
  CHUNK_FORMAT_INDEXES,
  COMPAT_PLAIN_XATTR_PFX,
  COMPAT_SB_CHKSUM,
  COMPRESSED_COMPACT,
  COMPRESSED_FULL,
  DeviceSlot,
  Dirent,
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
  InodeChunkIndex,
  InodeCompact,
  InodeExtended,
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
  SuperBlock,
  XATTR_PREFIXES,
  XattrEntry,
  XattrIbodyHeader,
  decoder,
  round_up,
  superblock_checksum,
  to_number,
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

/** What the superblock and the device table say about the rest of the image. */
interface Geometry {
  block_size: number;
  root_nid: number;
  epoch: number;
  /** Through the end of the last device in the unified address space. */
  disk_blocks: number;
  meta_blkaddr: number;
  xattr_blkaddr: number;
  extra_devices: number;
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

class ImageReader {
  readonly geometry: Geometry;
  readonly #cache: ChunkCache;
  readonly #prefixes: string[] = [];

  constructor(cache: ChunkCache, geometry: Geometry) {
    this.#cache = cache;
    this.geometry = geometry;
  }

  static async open(read: ReadAt): Promise<ImageReader> {
    const cache = new ChunkCache(read);
    const head = await cache.get(0, 4096);
    const sb = new SuperBlock(head.subarray(SUPER_OFFSET));
    if (sb.magic !== SUPER_MAGIC) throw new TypeError("not an EROFS image: bad magic");
    if (sb.blkszbits < 9 || sb.blkszbits > 16) unsupported(`block size 2^${sb.blkszbits}`);
    const block_size = 1 << sb.blkszbits;
    if (sb.feature_compat & COMPAT_SB_CHKSUM) {
      const stored = sb.checksum;
      // It covers the rest of the first block, which can be over 4 KiB.
      const block = await cache.get(0, Math.max(head.length, block_size));
      const computed = superblock_checksum(block, block_size);
      if (stored !== computed) {
        throw new TypeError(
          `bad EROFS superblock checksum: ${stored.toString(16)}, expected ${computed.toString(16)}`,
        );
      }
    }
    const compressed =
      sb.available_compr_algs !== 0 ||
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
    if (sb.dirblkbits) unsupported(`dirblkbits ${sb.dirblkbits}`);
    const extra_devices = sb.feature_incompat & INCOMPAT_DEVICE_TABLE ? sb.extra_devices : 0;
    let disk_blocks = sb.blocks;
    if (extra_devices) {
      const table = new Reader(
        await cache.get(sb.devt_slotoff * DeviceSlot.size, extra_devices * DeviceSlot.size),
      );
      for (let i = 0; i < extra_devices; i++) {
        const { uniaddr, blocks } = table.struct(DeviceSlot);
        if (uniaddr) disk_blocks = Math.max(disk_blocks, uniaddr + blocks);
      }
    }

    const reader = new ImageReader(cache, {
      block_size,
      root_nid: sb.root_nid,
      epoch: Number(sb.epoch),
      disk_blocks,
      meta_blkaddr: sb.meta_blkaddr,
      xattr_blkaddr: sb.xattr_blkaddr,
      extra_devices,
    });
    if (sb.xattr_prefix_count) {
      if (sb.packed_nid && !(sb.feature_compat & COMPAT_PLAIN_XATTR_PFX)) {
        unsupported("long xattr prefixes in the packed inode");
      }
      let pos = sb.xattr_prefix_start * 4;
      for (let i = 0; i < sb.xattr_prefix_count; i++) {
        pos = round_up(pos, 4);
        const length = new Reader(await cache.get(pos, U16LE.size)).struct(U16LE);
        const record = await cache.get(pos + U16LE.size, length);
        reader.#prefixes.push(
          (XATTR_PREFIXES[record[0]!] ?? "") + decoder.decode(record.subarray(1)),
        );
        pos += U16LE.size + length;
      }
    }
    return reader;
  }

  async inode(nid: number): Promise<Inode> {
    const { block_size, epoch, meta_blkaddr } = this.geometry;
    const offset = meta_blkaddr * block_size + nid * 32;
    const bytes = await this.#cache.get(offset, InodeExtended.size);
    const compact = new InodeCompact(bytes);
    const { format, xattr_icount, mode, u } = compact;
    if (format & ~0x1f) unsupported(`i_format 0x${format.toString(16)} at nid ${nid}`);
    const extended = format & 1 ? new InodeExtended(bytes) : undefined;
    const datalayout = (format >> 1) & 7;
    if (datalayout === COMPRESSED_FULL || datalayout === COMPRESSED_COMPACT) {
      throw new TypeError(`compressed EROFS images are not supported: nid ${nid} is compressed`);
    }
    if (datalayout > CHUNK_BASED) unsupported(`data layout ${datalayout} at nid ${nid}`);
    const xattr_isize = xattr_icount ? XattrIbodyHeader.size + 4 * (xattr_icount - 1) : 0;
    const inode: Inode = {
      nid,
      offset,
      header_size: (extended ? InodeExtended.size : InodeCompact.size) + xattr_isize,
      xattr_isize,
      datalayout,
      mode,
      uid: (extended ?? compact).uid,
      gid: (extended ?? compact).gid,
      size: extended ? to_number(extended.size) : compact.size,
      mtime: extended ? Number(extended.mtime) : epoch + compact.mtime,
      startblk: NULL_ADDR,
      rdev: 0,
      chunkformat: 0,
    };
    switch (mode & S_IFMT) {
      case S_IFDIR:
      case S_IFREG:
      case S_IFLNK:
        inode.startblk = u;
        if (datalayout === CHUNK_BASED) {
          inode.chunkformat = u & 0xffff;
          if (inode.chunkformat & CHUNK_FORMAT_48BIT) unsupported("48-bit chunk indexes");
        }
        break;
      case S_IFCHR:
      case S_IFBLK:
        inode.rdev = u;
        break;
    }
    return inode;
  }

  /** The inode's data as byte ranges of the image, in order. */
  async ranges(inode: Inode): Promise<ImageRange[]> {
    const { block_size: bs, extra_devices } = this.geometry;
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
        const unit = indexes ? InodeChunkIndex.size : U32LE.size;
        const chunk_bytes = bs * 2 ** (inode.chunkformat & CHUNK_FORMAT_BLKBITS_MASK);
        const chunks = Math.ceil(size / chunk_bytes);
        const start = round_up(inode.offset + inode.header_size, unit);
        const table = new Reader(await this.#cache.get(start, chunks * unit));
        for (let i = 0; i < chunks; i++) {
          let blkaddr: number;
          if (indexes) {
            const index = table.struct(InodeChunkIndex);
            if (extra_devices && index.device_id) {
              unsupported(`nid ${inode.nid} has data on an extra device`);
            }
            blkaddr = index.startblk_lo;
          } else blkaddr = table.struct(U32LE);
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
    const bs = this.geometry.block_size;
    const data = await this.contents(inode);
    const out = [];
    const bad = (what: string) => new TypeError(`bad EROFS image: ${what} at nid ${inode.nid}`);
    for (let base = 0; base < inode.size; base += bs) {
      const max = Math.min(bs, inode.size - base);
      const dirent = (i: number) => new Dirent(data.subarray(base + i * Dirent.size));
      const first_nameoff = dirent(0).nameoff;
      if (!first_nameoff || first_nameoff >= bs || first_nameoff % Dirent.size) {
        throw bad("bad directory block");
      }
      const count = first_nameoff / Dirent.size;
      for (let i = 0; i < count; i++) {
        const { nid, nameoff } = dirent(i);
        let end: number;
        if (i + 1 < count) end = dirent(i + 1).nameoff;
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
        out.push({ name, nid: to_number(nid) });
      }
    }
    return out;
  }

  async xattrs(inode: Inode): Promise<[string, Uint8Array][]> {
    if (!inode.xattr_isize) return [];
    const { block_size, xattr_blkaddr } = this.geometry;
    const start = inode.header_size - inode.xattr_isize;
    const body = new Reader(await this.#cache.get(inode.offset + start, inode.xattr_isize));
    const { shared_count } = body.struct(XattrIbodyHeader);
    const out: [string, Uint8Array][] = [];
    for (let i = 0; i < shared_count; i++) {
      const pos = xattr_blkaddr * block_size + body.struct(U32LE) * 4;
      const { name_len, value_size } = new XattrEntry(await this.#cache.get(pos, XattrEntry.size));
      const length = XattrEntry.size + name_len + value_size;
      out.push(this.#xattr(new Reader(await this.#cache.get(pos, length))));
    }
    while (body.offset < inode.xattr_isize) {
      out.push(this.#xattr(body));
      body.skip(round_up(body.offset, 4) - body.offset);
    }
    return out;
  }

  #xattr(reader: Reader): [string, Uint8Array] {
    const { name_len, name_index, value_size } = reader.struct(XattrEntry);
    const suffix = decoder.decode(reader.bytes(name_len));
    const prefix =
      name_index & 0x80 ? this.#prefixes[name_index & 0x7f] : XATTR_PREFIXES[name_index];
    if (prefix === undefined)
      throw new TypeError(`bad EROFS image: xattr name index ${name_index}`);
    return [prefix + suffix, reader.bytes(value_size).slice()];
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
  const reader = await ImageReader.open(read);
  const { block_size, disk_blocks, root_nid } = reader.geometry;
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
  await visit("/", root_nid);
  return { blockSize: block_size, size: disk_blocks * block_size, entries };
}

function is_opaque(xattrs: readonly [string, Uint8Array][]) {
  return xattrs.some(
    ([name, value]) =>
      (name === "trusted.overlay.opaque" || name === "user.overlay.opaque") &&
      value.length === 1 &&
      value[0] === 0x79,
  );
}
