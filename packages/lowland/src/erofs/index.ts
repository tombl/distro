// SPDX-License-Identifier: MIT

// EROFS images in JavaScript, in Node and browsers: read an image's tree and
// where its files' bytes lie, write reproducible layers, and lay out one disk
// whose metadata points at file data in other segments, such as several
// layers merged into one root.

export {
  type ImageEntry,
  type ImageEntryBase,
  type ImageListing,
  type ImageRange,
  type ReadAt,
  readImage,
} from "./read.ts";
export {
  type MountAttributes,
  type MountDirectory,
  type MountedImage,
  type MountExtent,
  type MountFile,
  mountImage,
  type MountImageOptions,
  type MountNode,
  type MountSpecial,
  type MountSymlink,
  type PackDirectory,
  type PackFile,
  type PackNode,
  packTree,
  type PackTreeOptions,
  type TreeEntries,
  type TreeSymlink,
  type TreeWhiteout,
} from "./write.ts";
export { mergeImages, type MergeImagesOptions } from "./merge.ts";
/** @internal */
export { concatStorage } from "./storage.ts";
