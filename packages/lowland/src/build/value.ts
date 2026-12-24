// SPDX-License-Identifier: MIT

// An artifact describes a file, a directory
// (a tree) or a symlink. Artifacts are lazy and immutable: making one does no
// I/O, and building one realizes its graph. An artifact names what to build,
// never how it is stored: a built tree is a Merkle root (tree.ts), and how
// its bytes are packed and mounted is the store's and executor's business.
//
// lowland/pkgs loads this file rather than the layer's index, so that a bundle
// that only describes packages holds no executor, machine or kernel.

import type { Scratch } from "./scratch.ts";
import { type Hash, check_hash } from "./tree.ts";

/** @internal */
export { BUILD_CPUS } from "./config.ts";

export interface FileOptions {
  /** Permission bits for the file wherever it is placed. Defaults to 0o644. */
  readonly mode?: number;
}

export interface ExecOptions {
  /** @internal Required execution environment, including its ABI version. Empty means Lowland. */
  readonly requires?: readonly string[];
  /** The root filesystem the command runs in: an artifact that builds to a tree. */
  readonly root: Artifact;
  /** The command and its arguments. */
  readonly argv: readonly string[];
  /** The environment. Nothing else is inherited. */
  readonly env?: Readonly<Record<string, string>>;
  /** The working directory. Defaults to `/`. */
  readonly cwd?: string;
  /** A name for logs, progress and errors. It is not part of the step's identity. */
  readonly label?: string;
  /**
   * Directories kept between runs of steps that share an id, such as a
   * compiler cache: `{ "/cache/ccache": "sqlite3" }`. The build's `scratch`
   * keeps them, and without one each is an empty tmpfs. Commands change them
   * in place, even when they fail, and may share them with steps running at
   * the same time: see {@link Scratch} for what that asks of a tool.
   * The mount paths are visible to the command and part of its identity.
   * Cache ids and contents are excluded and must not change the output, so
   * give steps that shouldn't trust each other different ids.
   */
  readonly caches?: Readonly<Record<string, string>>;
}

/** @internal An exec step, normalized. */
export interface Exec {
  readonly kind: "exec";
  readonly requires: readonly string[];
  readonly root: Artifact;
  readonly argv: readonly string[];
  readonly env: readonly (readonly [string, string])[];
  readonly cwd: string;
  readonly label: string | undefined;
  readonly caches: readonly (readonly [path: string, id: string])[];
}

/** @internal How an artifact is made. */
export type Source =
  | { readonly kind: "file"; readonly data: Uint8Array | Blob; readonly mode: number }
  | { readonly kind: "fetch"; readonly url: URL; readonly hash: Hash; readonly mode: number }
  | { readonly kind: "host"; readonly url: URL }
  | { readonly kind: "symlink"; readonly target: string }
  | {
      readonly kind: "tree";
      readonly entries: readonly (readonly [path: string, artifact: Artifact])[];
    }
  | { readonly kind: "union"; readonly trees: readonly Artifact[] }
  | { readonly kind: "merge"; readonly trees: readonly Artifact[] }
  | { readonly kind: "select"; readonly tree: Artifact; readonly path: string }
  | { readonly kind: "image"; readonly image: Artifact }
  | { readonly kind: "prebuilt"; readonly hash: Hash }
  | {
      readonly kind: "derive";
      readonly file: Artifact;
      readonly make: (blob: Blob) => Promise<Artifact>;
    }
  | Exec;

/**
 * Something to build: a file, a tree (a directory) or a symlink. Make one
 * with the functions in this module; a `Package` is one too. What an
 * artifact builds to is checked when it is built, where it is used.
 */
export class Artifact {
  // Keep the public type distinct from arbitrary objects after stripInternal.
  declare private readonly artifact: void;

  /** @internal */
  readonly source: Source;

  /** @internal Use the functions in this module, or subclass, as a `Package` does. */
  constructor(source: Source) {
    this.source = source;
  }
}

function make(source: Source): Artifact {
  const artifact = new Artifact(Object.freeze(source));
  Object.freeze(artifact);
  return artifact;
}

function check_mode(mode: number) {
  if (!Number.isInteger(mode) || mode < 0 || mode > 0o7777) {
    throw new TypeError(`a mode is permission bits, such as 0o755; got ${mode}`);
  }
  return mode;
}

function check_artifact(value: unknown, what: string): asserts value is Artifact {
  if (!(value instanceof Artifact)) throw new TypeError(`${what} must be an artifact`);
}

const by_key = <T>([a]: readonly [string, T], [b]: readonly [string, T]) =>
  a < b ? -1 : a > b ? 1 : 0;

/** @internal */
export function normalize_path(path: string): string {
  if (!path.startsWith("/"))
    throw new TypeError(`tree paths are absolute, got ${JSON.stringify(path)}`);
  const parts = path.split("/").filter(Boolean);
  if (parts.some((part) => part === "." || part === "..")) {
    throw new TypeError(`tree paths cannot contain . or .., got ${JSON.stringify(path)}`);
  }
  return `/${parts.join("/")}`;
}

/**
 * A file with these bytes: a `Uint8Array` (copied, so changing it later
 * doesn't change the artifact), a string (as UTF-8) or a `Blob`.
 */
export function file(data: Uint8Array | string | Blob, options: FileOptions = {}): Artifact {
  const bytes =
    typeof data === "string"
      ? new TextEncoder().encode(data)
      : data instanceof Uint8Array
        ? new Uint8Array(data)
        : data;
  if (!(bytes instanceof Uint8Array || bytes instanceof Blob)) {
    throw new TypeError("file() takes bytes, a string or a Blob");
  }
  return make({ kind: "file", data: bytes, mode: check_mode(options.mode ?? 0o644) });
}

/**
 * An input read afresh at build time, such as a patch shipped alongside a
 * recipe: `host(new URL("./fix.patch", import.meta.url))`. Web assets are
 * fetched as files with mode 0644. Use `fetch` with integrity for upstream
 * downloads. Node also reads file URLs for files, symlinks and directories.
 * Executable files and directories have mode 0755.
 */
export function host(url: string | URL): Artifact {
  const parsed = new URL(url);
  return make({ kind: "host", url: parsed });
}

/**
 * A file downloaded from `url` and checked against `integrity`, a
 * Subresource Integrity string such as `nix hash file` prints. Its identity
 * is the hash, so any store that has the bytes supplies them and the URL is
 * only a fallback.
 */
export function fetch(url: string | URL, integrity: string, options: FileOptions = {}): Artifact {
  return make({
    kind: "fetch",
    url: new URL(url),
    hash: integrityDigest(integrity),
    mode: check_mode(options.mode ?? 0o644),
  });
}

/** A symbolic link to `target`. */
export function symlink(target: string): Artifact {
  if (
    !target ||
    !target.isWellFormed() ||
    new TextEncoder().encode(target).length > 4095 ||
    target.includes("\0")
  ) {
    throw new TypeError(`invalid symlink target ${JSON.stringify(target)}`);
  }
  return make({ kind: "symlink", target });
}

/**
 * A tree with artifacts at absolute paths:
 * `tree({ "/build/src": src, "/build.sh": file(script) })`. Missing parent
 * directories are 0755. An entry that is a parent of another must be a tree,
 * and the entries inside it are combined with it as {@link union} does: they
 * may add to it, or repeat what it has, but anything they would replace is
 * an error. Use {@link merge} to replace. A directory the parent tree has
 * keeps its mode.
 */
export function tree(entries: Readonly<Record<string, Artifact>>): Artifact {
  const placed: [string, Artifact][] = [];
  for (const [path, value] of Object.entries(entries)) {
    check_artifact(value, path);
    placed.push([normalize_path(path), value]);
  }
  placed.sort(by_key);
  for (let i = 1; i < placed.length; i++) {
    if (placed[i]![0] === placed[i - 1]![0])
      throw new TypeError(`tree(): duplicate path ${placed[i]![0]}`);
  }
  return make({ kind: "tree", entries: Object.freeze(placed) });
}

/**
 * Trees combined, in any order: directories at the same path combine, and
 * identical entries at the same path are one entry. Anything else at the
 * same path is an error naming the path and where each entry came from:
 * files with different contents or modes, different symlinks, directories
 * with different modes, or entries of different kinds. So the order of the
 * trees doesn't matter, and repeating one changes nothing. No trees is the
 * empty tree.
 */
export function union(...trees: Artifact[]): Artifact {
  for (const [i, tree] of trees.entries()) check_artifact(tree, `union() argument ${i}`);
  return make({ kind: "union", trees: Object.freeze([...trees]) });
}

/**
 * Trees overlaid in order, later ones winning: at each path, directories
 * merge, and anything else replaces what the earlier trees had there,
 * including a directory and everything in it. A directory takes the mode of
 * the last tree that has it. Order matters, and so does grouping: a file in
 * between ends a run of directories, so `merge(a, merge(b, c))` can differ
 * from `merge(a, b, c)`. Use {@link union} unless replacing is the point.
 */
export function merge(...trees: Artifact[]): Artifact {
  for (const [i, tree] of trees.entries()) check_artifact(tree, `merge() argument ${i}`);
  return make({ kind: "merge", trees: Object.freeze([...trees]) });
}

/**
 * The entry at an absolute path in a tree: a file (with its mode), a
 * directory, as a tree, or a symlink, which isn't followed. Symlinks on
 * the way aren't followed either. `select(step, "/dev")` is part of a step's
 * output, sharing its build. `/` is the artifact itself.
 */
export function select(tree: Artifact, path: string): Artifact {
  check_artifact(tree, "select()'s tree");
  if (typeof path !== "string") throw new TypeError("select() takes an absolute path");
  return make({ kind: "select", tree, path: normalize_path(path) });
}

/**
 * The tree in an EROFS image file, such as the bootstrap seed. Its identity
 * is the Merkle root of the files in it, not the image's bytes, and the image
 * becomes a pack they are read from in place.
 */
export function image(file: Artifact): Artifact {
  check_artifact(file, "image()'s argument");
  return make({ kind: "image", image: file });
}

/** A tree built already, by its Merkle root, such as one a bundle ships. */
export function prebuilt(hash: Hash): Artifact {
  check_hash(hash, "tree hash");
  return make({ kind: "prebuilt", hash });
}

/**
 * @internal What `make` returns for the text of a built file, such as the
 * downloads a source's own lock file pins. `make` runs in every build that needs the
 * result, once the file is there, and must return equal artifacts for equal text.
 */
export function derive(file: Artifact, make_artifact: (text: string) => Artifact): Artifact {
  check_artifact(file, "derive()'s file");
  return make({ kind: "derive", file, make: async (blob) => make_artifact(await blob.text()) });
}

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const CACHE_ID = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/;

/** @internal */
export function normalize_exec(options: ExecOptions): Exec {
  check_artifact(options.root, "exec()'s root");
  const requires = options.requires ?? [];
  if (
    !Array.isArray(requires) ||
    [...requires].some((tag) => typeof tag !== "string" || !tag.trim())
  )
    throw new TypeError("exec() expects an array of nonempty tags in requires");
  const { argv } = options;
  if (!Array.isArray(argv) || argv.length === 0 || argv.some((arg) => typeof arg !== "string")) {
    throw new TypeError("exec() needs argv: a non-empty array of strings");
  }
  const env = Object.entries(options.env ?? {}).sort(by_key);
  for (const [name, value] of env) {
    if (!ENV_NAME.test(name)) throw new TypeError(`invalid environment variable name ${name}`);
    if (typeof value !== "string")
      throw new TypeError(`environment variable ${name} must be a string`);
  }
  const cwd = options.cwd ?? "/";
  if (!cwd.startsWith("/")) throw new TypeError(`cwd must be absolute, got ${cwd}`);
  const caches = Object.entries(options.caches ?? {}).sort(by_key);
  for (const [path, id] of caches) {
    if (path === "/" || path !== normalize_path(path)) {
      throw new TypeError(`cache paths must name a normalized directory below /, got ${path}`);
    }
    if (!CACHE_ID.test(id)) throw new TypeError(`invalid cache id ${JSON.stringify(id)}`);
  }
  return Object.freeze({
    kind: "exec" as const,
    requires: Object.freeze([...new Set(requires)].sort()),
    root: options.root,
    argv: Object.freeze([...argv]),
    env: Object.freeze(env.map((pair) => Object.freeze(pair))),
    cwd,
    label: options.label,
    caches: Object.freeze(caches.map((pair) => Object.freeze(pair))),
  });
}

/**
 * Whatever a command leaves at `/out` (a file, a tree or a symlink), run in
 * a fresh four-CPU machine whose root is `root`, with no network and no host
 * shares but its caches. Capture accepts up to 512 MiB of file data and 100,000 entries
 * including the root. The cache key covers the machine,
 * command, environment, working directory, cache mount paths and root tree
 * hash, so a dependency that rebuilds to the same files leaves it cached.
 */
export function exec(options: ExecOptions): Artifact {
  return make(normalize_exec(options));
}

const SRI = /^sha256-([A-Za-z0-9+/]{43}=)$/;

/** The hex SHA-256 a Subresource Integrity string names. */
export function integrityDigest(integrity: string): Hash {
  const match = SRI.exec(integrity);
  if (!match)
    throw new TypeError(`expected a sha256 integrity string such as "sha256-…", got ${integrity}`);
  const bytes = atob(match[1]!);
  let hex = "";
  for (let i = 0; i < bytes.length; i++) hex += bytes.charCodeAt(i).toString(16).padStart(2, "0");
  return hex;
}

/** The Subresource Integrity string for a hex SHA-256. */
export function integrity(hash: Hash): string {
  check_hash(hash);
  let bytes = "";
  for (let i = 0; i < 64; i += 2) bytes += String.fromCharCode(parseInt(hash.slice(i, i + 2), 16));
  return `sha256-${btoa(bytes)}`;
}
