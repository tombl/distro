// SPDX-License-Identifier: MIT

// Merges EROFS layers into one disk: the metadata from mountImage(), then
// the layers themselves as its segments. No file data is copied: each file
// points at its bytes in its layer, and only inline tails, which lie
// unaligned in a layer's metadata, are copied into the new metadata.

import { type ImageEntry, type ReadAt, readImage } from "./read.ts";
import {
  type MountDirectory,
  type MountExtent,
  type MountedImage,
  type MountImageOptions,
  type MountNode,
  mountImage,
} from "./write.ts";

/** Options for {@link mergeImages}. */
export type MergeImagesOptions = Pick<MountImageOptions, "deviceTable">;

type Directory = Extract<ImageEntry, { type: "directory" }>;

interface LayerDirectory {
  entry: Directory;
  children: Map<string, LayerNode>;
}

type LayerNode = LayerDirectory | { entry: Exclude<ImageEntry, Directory> };

interface MergedDirectory {
  layer: number;
  entry: Directory;
  children: Map<string, Merged>;
}

type Merged = MergedDirectory | { layer: number; entry: Exclude<ImageEntry, Directory> };

/** Builds a layer's tree from its entries, which list parents first. */
function layer_tree(entries: readonly ImageEntry[]): LayerDirectory {
  const directories = new Map<string, LayerDirectory>();
  let root: LayerDirectory | undefined;
  for (const entry of entries) {
    const node: LayerNode = entry.type === "directory" ? { entry, children: new Map() } : { entry };
    if (entry.path === "/") {
      root = node as LayerDirectory;
    } else {
      const slash = entry.path.lastIndexOf("/");
      const parent = directories.get(entry.path.slice(0, slash) || "/")!;
      parent.children.set(entry.path.slice(slash + 1), node);
    }
    if ("children" in node) directories.set(entry.path, node);
  }
  return root!;
}

function merge_into(target: MergedDirectory, source: LayerDirectory, layer: number) {
  for (const [name, child] of source.children) {
    if (child.entry.type === "whiteout") {
      target.children.delete(name);
    } else if ("children" in child) {
      const existing = target.children.get(name);
      if (existing && "children" in existing && !child.entry.opaque) {
        existing.layer = layer;
        existing.entry = child.entry;
        merge_into(existing, child, layer);
      } else {
        const fresh: MergedDirectory = { layer, entry: child.entry, children: new Map() };
        target.children.set(name, fresh);
        merge_into(fresh, child, layer);
      }
    } else {
      target.children.set(name, { layer, entry: child.entry });
    }
  }
}

/**
 * Merges EROFS layers, lowest first, into one disk with the union of their
 * trees, as overlayfs would show them: later layers win, directories merge,
 * whiteouts delete what is below them, and opaque directories hide it. The
 * result has no whiteouts or overlay markers. Hard links within a layer stay
 * hard links.
 *
 * The disk is the returned metadata followed by each layer in order.
 * Each layer must be as long as {@link readImage} reports,
 * which images from mkfs.erofs and {@link packTree} are, and so is a disk
 * from this function or {@link mountImage}, so merged disks merge again.
 * Layers are read through `layers`, metadata only, and must be uncompressed.
 *
 * @example Merge two layer files into one disk
 * ```ts
 * const blobs = [await openAsBlob("base.erofs"), await openAsBlob("app.erofs")];
 * const merged = await mergeImages(
 *   blobs.map((blob) => async (offset, length) =>
 *     new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer()),
 *   ),
 * );
 * const disk = blobStorage(new Blob([merged.metadata, ...blobs]));
 * ```
 */
export async function mergeImages(
  layers: readonly ReadAt[],
  options: MergeImagesOptions = {},
): Promise<MountedImage> {
  if (!layers.length) throw new TypeError("there are no images to merge");
  const listings = await Promise.all(layers.map((read) => readImage(read)));
  const bs = listings[0]!.blockSize;
  listings.forEach((listing, i) => {
    if (listing.blockSize !== bs) {
      throw new TypeError(`image ${i} has block size ${listing.blockSize}, not ${bs}`);
    }
  });

  let root: MergedDirectory | undefined;
  listings.forEach((listing, layer) => {
    const tree = layer_tree(listing.entries);
    if (!root || tree.entry.opaque) root = { layer, entry: tree.entry, children: new Map() };
    else {
      root.layer = layer;
      root.entry = tree.entry;
    }
    merge_into(root, tree, layer);
  });

  // Convert what survived. Entries that share an inode in one layer share a node.
  const leaves = new Map<string, Promise<MountNode>>();
  const leaf = (layer: number, entry: Exclude<ImageEntry, Directory>): Promise<MountNode> => {
    const key = `${layer}:${entry.inode}`;
    let node = leaves.get(key);
    if (!node) {
      node = convert_leaf(layers[layer]!, layer, entry, bs);
      leaves.set(key, node);
    }
    return node;
  };
  const convert = async (merged: Merged): Promise<MountNode> => {
    if (!("children" in merged)) return leaf(merged.layer, merged.entry);
    const names = [...merged.children.keys()];
    const children = await Promise.all(names.map((name) => convert(merged.children.get(name)!)));
    return {
      ...attributes(merged.entry),
      type: "directory",
      entries: new Map(names.map((name, i) => [name, children[i]!])),
    } satisfies MountDirectory;
  };
  const tree = (await convert(root!)) as MountDirectory;
  return mountImage(tree, {
    segments: listings.map((listing) => listing.size),
    blockSize: bs,
    deviceTable: options.deviceTable,
  });
}

function attributes(entry: ImageEntry) {
  const { mode, uid, gid, mtime, xattrs } = entry;
  return { mode, uid, gid, mtime, xattrs };
}

async function convert_leaf(
  read: ReadAt,
  layer: number,
  entry: Exclude<ImageEntry, Directory>,
  bs: number,
): Promise<MountNode> {
  switch (entry.type) {
    case "file": {
      const extents: MountExtent[] = [];
      let tail: Uint8Array | undefined;
      for (const [i, range] of entry.data.entries()) {
        const last = i === entry.data.length - 1;
        if (
          range.offset === null ||
          (range.offset % bs === 0 && (last || range.length % bs === 0))
        ) {
          extents.push({ segment: layer, offset: range.offset, length: range.length });
        } else if (last && range.length < bs) {
          tail = (await read(range.offset, range.length)).slice(0, range.length);
        } else {
          throw new TypeError(
            `${entry.path} in image ${layer} has unaligned data at byte ${range.offset}`,
          );
        }
      }
      return { ...attributes(entry), type: "file", size: entry.size, extents, tail };
    }
    case "symlink":
      return { ...attributes(entry), type: "symlink", target: entry.target };
    case "char-device":
    case "block-device":
      return { ...attributes(entry), type: entry.type, rdev: entry.rdev };
    case "fifo":
    case "socket":
      return { ...attributes(entry), type: entry.type };
    case "whiteout":
      throw new TypeError("unreachable: whiteouts are removed by the merge");
  }
}
