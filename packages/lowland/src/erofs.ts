// SPDX-License-Identifier: MIT

// Uncompressed EROFS images of plain trees: files, directories and symlinks
// with their permissions. Owners and extended attributes are not kept, and
// every file has the same date.
// The kernel's fs/erofs/erofs_fs.h describes the format.

/** A regular file. */
export interface ImageFile {
  readonly type: "file";
  /** Permission bits. Defaults to `0o644`. */
  readonly mode?: number;
  readonly data: Blob;
}

/** A symbolic link. */
export interface ImageSymlink {
  readonly type: "symlink";
  readonly target: string;
}

/** A directory. */
export interface ImageDirectory {
  readonly type: "directory";
  /** Permission bits. Defaults to `0o755`. */
  readonly mode?: number;
  readonly entries: ReadonlyMap<string, ImageNode>;
}

/** Anything a directory holds. */
export type ImageNode = ImageFile | ImageSymlink | ImageDirectory;

const BLOCK = 4096;
const SUPER = 1024;
const SUPER_SIZE = 128;
const MAGIC = 0xe0f5e1e2;
/** Inodes are addressed in units of this many bytes. */
const SLOT = 32;
/** The larger of the two inode forms, which any file size fits. */
const INODE = 64;
const DIRENT = 12;
const LABEL_LENGTH = 16;
const NAME_LENGTH = 255;
/**
 * When every file was changed: 2 January 1980. Zip files can't hold a date
 * before 1980, and on this day it is 1980 in every time zone.
 */
const TIME = 315_619_200n;

/** Where a file's bytes are: in whole blocks, or with the last ones after the inode. */
const PLAIN = 0;
const INLINE = 2;

const TYPES = {
  file: { mode: 0o100000, entry: 1 },
  directory: { mode: 0o040000, entry: 2 },
  symlink: { mode: 0o120000, entry: 7 },
} as const;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

const round_up = (n: number, to: number) => Math.ceil(n / to) * to;
const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

function compare(a: Uint8Array, b: Uint8Array) {
  const length = Math.min(a.length, b.length);
  for (let i = 0; i < length; i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return a.length - b.length;
}

/** A node placed in the image that {@link writeImage} is laying out. */
interface Placed {
  readonly node: ImageNode;
  /** The byte offset of its inode. */
  readonly offset: number;
  /** A symlink's target. */
  readonly target: Uint8Array;
  /** A directory's entries in the order of their names' bytes, with `.` and `..`. */
  entries: readonly (readonly [name: Uint8Array, inode: Placed])[];
}

function encode_name(name: string) {
  const bytes = encoder.encode(name);
  if (!name || name === "." || name === ".." || /[/\0]/.test(name) || bytes.length > NAME_LENGTH)
    throw new TypeError(`invalid file name ${JSON.stringify(name)}`);
  return bytes;
}

/** Splits a directory's entries into blocks. */
function directory_blocks(entries: Placed["entries"]) {
  const blocks: (typeof entries)[number][][] = [];
  let used = BLOCK;
  for (const entry of entries) {
    const size = DIRENT + entry[0].length;
    if (used + size > BLOCK) {
      blocks.push([]);
      used = 0;
    }
    blocks.at(-1)!.push(entry);
    used += size;
  }
  return blocks;
}

/**
 * Writes a tree as an EROFS image that the kernel can mount. The same tree
 * always gives the same bytes, and every file is dated 2 January 1980. The
 * image refers to the files' blobs rather than copying them, and holds a blob
 * that several files share once.
 *
 * @example Boot a machine from a tree
 * ```ts
 * const image = writeImage(root, { label: "LOWLAND_ROOT" });
 * ```
 */
export function writeImage(
  root: ImageDirectory,
  { label = "" }: { readonly label?: string } = {},
): Blob {
  const label_bytes = encoder.encode(label);
  if (label_bytes.length > LABEL_LENGTH)
    throw new RangeError(`a label has at most ${LABEL_LENGTH} bytes: ${label}`);

  // Place the inodes, each directory's after its own.
  let end = SUPER + SUPER_SIZE;
  const place = (node: ImageNode): Placed => {
    const target = encoder.encode(node.type === "symlink" ? node.target : "");
    const size = INODE + target.length;
    if (size > BLOCK) throw new RangeError("a symlink's target is too long");
    // A target has to be in the same block as the end of its inode.
    if ((end % BLOCK) + size > BLOCK) end = round_up(end, BLOCK);
    const offset = end;
    end = round_up(end + size, SLOT);
    return { node, offset, target, entries: [] };
  };
  const inodes = [place(root)];
  const parents = new Map([[inodes[0]!, inodes[0]!]]);
  for (const inode of inodes) {
    if (inode.node.type !== "directory") continue;
    const children = [...inode.node.entries]
      .map(([name, node]) => [encode_name(name), node] as const)
      .sort(([a], [b]) => compare(a, b))
      .map(([name, node]) => [name, place(node)] as const);
    for (const [, child] of children) {
      inodes.push(child);
      parents.set(child, inode);
    }
    inode.entries = [
      [encoder.encode("."), inode] as const,
      [encoder.encode(".."), parents.get(inode)!] as const,
      ...children,
    ].sort(([a], [b]) => compare(a, b));
  }

  // Then the directories' entries, and last the files.
  let block = Math.ceil(end / BLOCK);
  const directories = new Map<Placed, ReturnType<typeof directory_blocks>>();
  for (const inode of inodes) {
    if (inode.node.type === "directory") directories.set(inode, directory_blocks(inode.entries));
  }
  const starts = new Map<Placed | Blob, number>();
  for (const [inode, blocks] of directories) {
    starts.set(inode, block);
    block += blocks.length;
  }
  const metadata = new Uint8Array(block * BLOCK);
  const parts: BlobPart[] = [metadata];
  for (const { node } of inodes) {
    if (node.type !== "file" || starts.has(node.data)) continue;
    starts.set(node.data, block);
    const size = round_up(node.data.size, BLOCK);
    parts.push(node.data, new Uint8Array(size - node.data.size));
    block += size / BLOCK;
  }
  if (block > 0xffffffff) throw new RangeError("the image is too big");

  const v = view(metadata);
  v.setUint32(SUPER, MAGIC, true);
  v.setUint8(SUPER + 12, Math.log2(BLOCK));
  v.setUint16(SUPER + 14, inodes[0]!.offset / SLOT, true);
  v.setBigUint64(SUPER + 16, BigInt(inodes.length), true);
  v.setUint32(SUPER + 36, block, true);
  metadata.set(label_bytes, SUPER + 64);

  for (const [number, inode] of inodes.entries()) {
    const { node, offset, target } = inode;
    let size = target.length;
    let links = 1;
    if (node.type === "file") size = node.data.size;
    if (node.type === "directory") {
      const blocks = directories.get(inode)!;
      blocks.forEach((entries, index) => {
        const base = (starts.get(inode)! + index) * BLOCK;
        let name_at = entries.length * DIRENT;
        entries.forEach(([name, child], i) => {
          const at = base + i * DIRENT;
          v.setBigUint64(at, BigInt(child.offset / SLOT), true);
          v.setUint16(at + 8, name_at, true);
          v.setUint8(at + 10, TYPES[child.node.type].entry);
          metadata.set(name, base + name_at);
          name_at += name.length;
        });
        size = index * BLOCK + name_at;
      });
      // Its name, its own "." and each subdirectory's "..".
      links = 2;
      for (const child of node.entries.values()) if (child.type === "directory") links++;
    }
    const mode =
      node.type === "symlink" ? 0o777 : (node.mode ?? (node.type === "file" ? 0o644 : 0o755));
    if (mode & ~0o7777) throw new RangeError(`invalid mode 0o${mode.toString(8)}`);
    const layout = node.type === "symlink" ? INLINE : PLAIN;
    v.setUint16(offset, 1 | (layout << 1), true);
    v.setUint16(offset + 4, TYPES[node.type].mode | mode, true);
    v.setBigUint64(offset + 8, BigInt(size), true);
    v.setUint32(offset + 16, starts.get(node.type === "file" ? node.data : inode) ?? 0, true);
    v.setUint32(offset + 20, number + 1, true);
    v.setBigUint64(offset + 32, TIME, true);
    v.setUint32(offset + 44, links, true);
    metadata.set(target, offset + INODE);
  }
  return new Blob(parts);
}

/** Reads metadata, keeping what it has read. */
function cached_reader(image: Blob) {
  const CHUNK = 64 * 1024;
  const chunks = new Map<number, Promise<Uint8Array>>();
  return async (offset: number, length: number) => {
    if (offset + length > image.size) throw new TypeError("bad EROFS image: it is cut short");
    const bytes = new Uint8Array(length);
    for (let at = offset - (offset % CHUNK); at < offset + length; at += CHUNK) {
      let chunk = chunks.get(at);
      if (!chunk) {
        const part = image.slice(at, at + CHUNK);
        chunk = part.arrayBuffer().then((buffer) => new Uint8Array(buffer));
        chunks.set(at, chunk);
      }
      const from = Math.max(offset, at);
      bytes.set((await chunk).subarray(from - at, offset + length - at), from - offset);
    }
    return bytes;
  };
}

/**
 * Reads the tree of an uncompressed EROFS image, such as one from
 * {@link writeImage} or from `mkfs.erofs` without `-z`. It reads only
 * metadata: the files' blobs are slices of the image. An image that holds
 * something a tree can't, such as a device or an extended attribute, is an
 * error. Owners and times are ignored.
 *
 * @example Read a file of an image
 * ```ts
 * const { entries } = await readImage(image);
 * const file = entries.get("hello.txt");
 * if (file?.type === "file") console.log(await file.data.text());
 * ```
 */
export async function readImage(image: Blob): Promise<ImageDirectory> {
  const read = cached_reader(image);
  const head = view(await read(SUPER, SUPER_SIZE));
  if (head.getUint32(0, true) !== MAGIC) throw new TypeError("not an EROFS image");
  const features = head.getUint32(80, true);
  if (features) {
    throw new TypeError(
      `the EROFS image is compressed or uses other features that aren't supported (0x${features.toString(16)})`,
    );
  }
  const block_size = 2 ** head.getUint8(12);
  const inodes = head.getUint32(40, true) * block_size;

  const directories = new Set<number>();
  const visit = async (nid: number, path: string): Promise<ImageNode> => {
    const bad = (what: string) => new TypeError(`bad EROFS image: ${what} at ${path || "/"}`);
    const offset = inodes + nid * SLOT;
    // Reading the longer form is safe: only the last inode can be too close to the end.
    const inode = view(await read(offset, Math.min(INODE, image.size - offset)));
    const format = inode.getUint16(0, true);
    const extended = format & 1;
    const layout = format >> 1;
    if (layout !== PLAIN && layout !== INLINE) throw bad(`data layout ${layout}`);
    if (inode.getUint16(2, true)) throw new TypeError(`${path || "/"} has extended attributes`);
    const mode = inode.getUint16(4, true) & 0o7777;
    const size = extended ? Number(inode.getBigUint64(8, true)) : inode.getUint32(8, true);
    const start = inode.getUint32(16, true) * block_size;
    const tail = layout === INLINE ? size % block_size : 0;
    const ranges: [offset: number, length: number][] = [];
    if (size > tail) ranges.push([start, size - tail]);
    if (tail) ranges.push([offset + (extended ? INODE : SLOT), tail]);
    if (ranges.some(([at, length]) => at + length > image.size)) throw bad("data past the end");

    const type = inode.getUint16(4, true) & ~0o7777;
    if (type === TYPES.file.mode) {
      const parts = ranges.map(([at, length]) => image.slice(at, at + length));
      return { type: "file", mode, data: parts.length === 1 ? parts[0]! : new Blob(parts) };
    }

    if (type !== TYPES.symlink.mode && type !== TYPES.directory.mode)
      throw new TypeError(`${path} is not a file, directory or symlink`);
    const data = new Uint8Array(size);
    let filled = 0;
    for (const [at, length] of ranges) {
      data.set(await read(at, length), filled);
      filled += length;
    }
    if (type === TYPES.symlink.mode) return { type: "symlink", target: decoder.decode(data) };

    if (directories.has(nid)) throw bad("a directory in two places");
    directories.add(nid);
    const entries = new Map<string, ImageNode>();
    for (let base = 0; base < size; base += block_size) {
      const block = data.subarray(base, base + block_size);
      const v = view(block);
      // The first name begins where the entries end.
      const count = block.length < DIRENT ? 0 : v.getUint16(8, true) / DIRENT;
      if (!count || !Number.isInteger(count) || count * DIRENT > block.length)
        throw bad("directory block");
      for (let i = 0; i < count; i++) {
        const at = i * DIRENT;
        const from = v.getUint16(at + 8, true);
        const to = i + 1 < count ? v.getUint16(at + DIRENT + 8, true) : block.length;
        // The last name can end in zeros.
        const name = decoder.decode(block.subarray(from, to)).replace(/\0+$/, "");
        if (name === "." || name === "..") continue;
        if (!name || /[/\0]/.test(name) || entries.has(name)) throw bad("file name");
        const child = Number(v.getBigUint64(at, true));
        entries.set(name, await visit(child, `${path}/${name}`));
      }
    }
    return { type: "directory", mode, entries };
  };
  const root = await visit(head.getUint16(14, true), "");
  if (root.type !== "directory")
    throw new TypeError("bad EROFS image: the root is not a directory");
  return root;
}
