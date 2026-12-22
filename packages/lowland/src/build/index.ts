// SPDX-License-Identifier: MIT

/**
 * Build software from source in Lowland machines, cached by content.
 *
 * An artifact describes a file, a tree (a directory) or a symlink: bytes
 * (`file`), a host path (`host`), a checked download (`fetch`), a link
 * (`symlink`), artifacts placed at paths (`tree`), trees combined where
 * they agree (`union`) or overlaid with later ones winning (`merge`), the
 * entry at a path in a tree (`select`), the tree in an EROFS image
 * (`image`), a tree built already (`prebuilt`), or what a command leaves at
 * `/out` in a fresh machine (`exec`). Making an artifact does no I/O. `build()` realizes a graph once;
 * a built tree is named by its Merkle root, so a step whose inputs build to
 * the same files never runs twice.
 *
 * @example
 * ```ts
 * import { build, memoryStore, select } from "lowland/build";
 * import { sqlite3 } from "lowland/pkgs";
 *
 * const shell = select(sqlite3(), "/usr/bin/sqlite3");
 * const result = await build(shell, { store: memoryStore() });
 * const binary = await result.read();
 * ```
 *
 * @module
 */

export {
  Artifact,
  exec,
  type ExecOptions,
  fetch,
  file,
  type FileOptions,
  host,
  image,
  integrity,
  integrityDigest,
  merge,
  prebuilt,
  select,
  symlink,
  tree,
  union,
} from "./value.ts";
export { build, type BuildEvent, type BuildOptions, type BuildResult } from "./build.ts";
export type { Scratch } from "./scratch.ts";
export { httpStore, memoryStore, overlayStore, type Store } from "./store.ts";
export { type Extent, type PackRef } from "./records.ts";
export { compareNames, decodeTree, encodeTree, type Hash, type TreeEntry } from "./tree.ts";
export { CommandFailure } from "./executor.ts";

/** @internal Shared with the CLI, the Node store and the packages, not published. */
export { type Built, store_trees } from "./build.ts";
/** @internal */
export { files } from "./materialize.ts";
/** @internal */
export { platform } from "./platform.ts";
/** @internal */
export { type Shell, ShellExit } from "./shell.ts";
/** @internal */
export { check_hash, ROOT_MODE } from "./tree.ts";
/** @internal */
export type { Exec, Source } from "./value.ts";
