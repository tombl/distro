// SPDX-License-Identifier: MIT

import { readImage } from "../erofs/index.ts";
import type { Guest } from "../guest/index.ts";
import type { BlockStorage } from "../devices/block.ts";
import { machineExecutor } from "./executor.ts";
import { disk, files } from "./materialize.ts";
import { platform } from "./platform.ts";
import {
  type Extent,
  type PackRef,
  decodeLocations,
  decodeResult,
  encodeIndex,
  encodeLocations,
  encodeResult,
  normalizePacks,
} from "./records.ts";
import type { Scratch } from "./scratch.ts";
import { type Shell, ShellExit, type StepShell } from "./shell.ts";
import { damaged, read_record, type Store } from "./store.ts";
import {
  type Hash,
  MissingObject,
  ROOT_MODE,
  type TreeEntry,
  compareNames,
  decodeTree,
  encodeTree,
  sortEntries,
} from "./tree.ts";
import { Artifact, type Exec, file as fileArtifact } from "./value.ts";

/**
 * What an artifact built to, and the packs holding the bytes of
 * the files in it. A file in no listed pack is a loose object in the store.
 */
export type Built =
  | {
      readonly kind: "file";
      readonly hash: Hash;
      readonly size: number;
      readonly mode: number;
      readonly packs: readonly PackRef[];
    }
  | { readonly kind: "tree"; readonly hash: Hash; readonly packs: readonly PackRef[] }
  | { readonly kind: "symlink"; readonly target: string; readonly packs: readonly PackRef[] };

/** Reads and writes tree objects through a store, caching them. */
export interface Trees {
  read(hash: Hash, signal?: AbortSignal): Promise<readonly TreeEntry[]>;
  /** Stores a directory's entries, in any order, and resolves to its hash. */
  write(entries: Iterable<TreeEntry>): Promise<Hash>;
}

/** One exec step, with its root built. */
export interface Step {
  /** What the step's output is cached under. */
  readonly key: Hash;
  readonly label: string | undefined;
  readonly root: Built & { kind: "tree" };
  readonly argv: readonly string[];
  readonly env: readonly (readonly [string, string])[];
  readonly cwd: string;
  /** Scratch directories to mount; see `ExecOptions.caches`. */
  readonly caches: readonly (readonly [path: string, id: string])[];
}

export interface StepContext {
  readonly store: Store;
  /** What keeps the step's caches. Without it, each is empty. */
  readonly scratch?: Scratch;
  readonly trees: Trees;
  /** Cancelled by the caller or the first failing branch of this build. */
  readonly signal: AbortSignal;
  /** Set if this step may open a shell. */
  readonly shell?: StepShell;
  /** Index a captured directory using the same path as image(). */
  ingest(pack: Blob): Promise<Built>;
  /** Output from the step, for logs and progress. */
  log(chunk: Uint8Array): void;
}

/** Runs exec steps on cache misses. */
export interface Executor {
  /** Stable, versioned identity of the guest ABI and observable machine settings. */
  readonly identity: string;
  run(step: Step, context: StepContext): Promise<Built>;
}

export type BuildEvent =
  | { readonly type: "start"; readonly key: Hash; readonly label: string | undefined }
  | {
      readonly type: "log";
      readonly key: Hash;
      readonly label: string | undefined;
      readonly chunk: Uint8Array;
    }
  | {
      readonly type: "done";
      readonly key: Hash;
      readonly label: string | undefined;
      readonly cached: boolean;
      readonly ms: number;
    };

export interface BuildOptions {
  /** Where outputs are kept and looked up. */
  readonly store: Store;
  /**
   * Keeps the directories steps name in `caches` between builds, such as
   * `diskScratch()` from `lowland/node`. Without it, they start out empty.
   */
  readonly scratch?: Scratch;
  /** How many steps may run at once. Defaults to 1. */
  readonly jobs?: number;
  /** Cancels the build and kills its machines. Use AbortSignal.timeout() for a deadline. */
  readonly signal?: AbortSignal;
  readonly onProgress?: (event: BuildEvent) => void;
  /** For the command line: the content key of each step, including shared ones. */
  readonly onStep?: (recipe: Exec, key: Hash) => void;
  /**
   * Fail rather than fetch a source or host asset over HTTP. Stores are still
   * consulted, so leave out remote ones too.
   */
  readonly offline?: boolean;
  /** For the command line: check that the result is whole too, because all of it is about to be read. */
  readonly whole?: boolean;
  /** For the command line: opens a shell in a step's machine. */
  readonly shell?: Shell;
  /** For tests: what runs exec steps, instead of a machine. */
  readonly executor?: Executor;
}

/** What an artifact built to. */
export interface BuildResult {
  readonly kind: "file" | "tree" | "symlink";
  /** A file's SHA-256 or a tree's Merkle root; undefined for a symlink. */
  readonly hash: Hash | undefined;
  /** A symlink's target. */
  readonly target: string | undefined;
  /** The store the result's bytes are in. */
  readonly store: Store;
  /**
   * The bytes of a file: the result itself, or the file at `path` in a tree
   * result. Symlinks along the path are not followed.
   */
  read(path?: string): Promise<Blob>;
  /** A read-only EROFS block device backed by the store. Requires a tree. */
  disk(): Promise<BlockStorage>;
  /** For the command line: the result as the store holds it. */
  readonly built: Built;
}

const encoder = new TextEncoder();

async function sha256_text(text: string): Promise<Hash> {
  return platform.sha256(encoder.encode(text));
}

/** A lock file can name hundreds of downloads, all from one server. */
const DOWNLOADS = 16;

/** The ref under which a tree's locations record is kept, for prebuilt(). */
const locations_key = (root: Hash) => sha256_text(`lowland.build.locations/1\0${root}`);
/** The ref under which an image's ingested tree is kept. */
const image_key = (image: Hash) => sha256_text(`lowland.build.image/1\0${image}`);

// Promise.all alone would let a failed build return with siblings still
// writing to the store. Cancel other branches immediately, then drain them.
async function join<T>(tasks: Promise<T>[], failure?: AbortController): Promise<T[]> {
  try {
    return await Promise.all(tasks);
  } catch (error) {
    // A conflict is raised again with its full path and sources, so it
    // must not become the build's abort reason first.
    if (!(error instanceof TreeConflict)) failure?.abort(error);
    await Promise.allSettled(tasks);
    throw error;
  }
}

function limiter(count: number, failure: AbortController) {
  if (!Number.isSafeInteger(count) || count < 1)
    throw new RangeError("jobs must be a positive integer");
  let running = 0;
  const waiting: (() => void)[] = [];
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (running < count) running++;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      return await task();
    } catch (error) {
      // Cancel before releasing the slot, so a queued step can't start.
      failure.abort(error);
      throw error;
    } finally {
      const next = waiting.shift();
      if (next) next(); // Transfer the slot directly to the next waiter.
      else running--;
    }
  };
}

// A substitute-only build can still calculate the identity of literal
// inputs. Require their objects to be available in the read-only store.
async function put_input(
  store: Store,
  blob: Blob,
  signal?: AbortSignal,
  hash?: Hash,
): Promise<Hash> {
  signal?.throwIfAborted();
  if (store.writable) return store.put(blob, hash);
  const actual = hash ?? (await platform.sha256Blob(blob));
  if (!(await store.get(actual, signal)))
    throw new Error(`read-only store has no input object ${actual}`);
  return actual;
}

/** Tree objects through a store, cached for one build. */
export function store_trees(store: Store, signal?: AbortSignal): Trees {
  const cache = new Map<Hash, Promise<readonly TreeEntry[]>>();
  return {
    read(hash, reading) {
      let entries = cache.get(hash);
      if (!entries) {
        entries = (async () => {
          const blob = await store.get(hash, reading);
          if (!blob) throw new MissingObject(`the store has no tree object ${hash}`);
          const bytes = new Uint8Array(await blob.arrayBuffer());
          try {
            return decodeTree(bytes);
          } catch (error) {
            throw await damaged(store, [hash], `cannot read the tree object ${hash}`, error);
          }
        })();
        cache.set(hash, entries);
        entries.catch(() => cache.delete(hash));
      }
      return entries;
    },
    async write(entries) {
      const sorted = sortEntries(entries);
      const bytes = encodeTree(sorted);
      const hash = await platform.sha256(bytes);
      let pending = cache.get(hash);
      if (!pending) {
        pending = put_input(store, new Blob([bytes]), signal, hash).then(() => sorted);
        cache.set(hash, pending);
        pending.catch(() => cache.delete(hash));
      }
      await pending;
      return hash;
    },
  };
}

/**
 * Two entries at one path that a strict combination can't
 * reconcile. `path` is relative to the trees being combined, without a
 * leading slash. A memoized combination shares its rejection, so a caller
 * adding context throws a new one rather than changing this.
 */
export class TreeConflict extends Error {
  readonly path: string;
  readonly entries: readonly TreeEntry[];

  constructor(path: string, entries: readonly TreeEntry[]) {
    super(`conflicting entries at /${path}`);
    this.path = path;
    this.entries = entries;
  }

  within(name: string): TreeConflict {
    return new TreeConflict(`${name}/${this.path}`, this.entries);
  }
}

/**
 * Combinations already made in one build, by operation and
 * inputs, so a repeated subtree combines once however often it recurs.
 */
export type Combined = Map<string, Promise<Hash>>;

function memoized(memo: Combined, key: string, make: () => Promise<Hash>): Promise<Hash> {
  let hash = memo.get(key);
  if (!hash) {
    memo.set(key, (hash = make()));
  }
  return hash;
}

/** Whether two entries at the same path are the same entry. */
export function same_entry(a: TreeEntry, b: TreeEntry): boolean {
  if (a.kind !== b.kind || a.mode !== b.mode) return false;
  if (a.kind === "symlink") return a.target === (b as typeof a).target;
  return a.hash === (b as typeof a).hash;
}

/**
 * Combines trees strictly, in any order, sharing every subtree
 * they agree on: identical entries are one entry, directories with the same
 * mode combine, and anything else throws a TreeConflict.
 */
export async function union_trees(
  trees: Trees,
  roots: readonly Hash[],
  memo: Combined = new Map(),
  failure?: AbortController,
): Promise<Hash> {
  const unique = [...new Set(roots)].sort();
  if (unique.length === 0) return trees.write([]);
  if (unique.length === 1) return unique[0]!;
  return memoized(memo, `union ${unique.join(" ")}`, async () => {
    const listings = await join(
      unique.map((root) => trees.read(root)),
      failure,
    );
    const groups = new Map<string, TreeEntry[]>();
    for (const listing of listings) {
      for (const entry of listing) {
        const group = groups.get(entry.name);
        if (!group) groups.set(entry.name, [entry]);
        else if (!group.some((other) => same_entry(other, entry))) group.push(entry);
      }
    }
    const entries = await join(
      [...groups].map(async ([name, group]) => {
        const first = group[0]!;
        if (group.length === 1) return first;
        if (
          first.kind !== "dir" ||
          group.some((entry) => entry.kind !== "dir" || entry.mode !== first.mode)
        ) {
          throw new TreeConflict(name, group);
        }
        const children = group.map((entry) => (entry as { hash: Hash }).hash);
        try {
          return { ...first, hash: await union_trees(trees, children, memo, failure) };
        } catch (error) {
          throw error instanceof TreeConflict ? error.within(name) : error;
        }
      }),
      failure,
    );
    return trees.write(entries);
  });
}

/**
 * Overlays trees in order, sharing every unchanged subtree: at each
 * name, a run of directories merges, and anything else replaces what came
 * before. All the trees merge at once, so the cost is linear in what changes.
 */
export async function merge_trees(
  trees: Trees,
  roots: readonly Hash[],
  memo: Combined = new Map(),
  failure?: AbortController,
): Promise<Hash> {
  const unique = roots.filter((root, i) => i === 0 || root !== roots[i - 1]);
  if (unique.length === 0) return trees.write([]);
  if (unique.length === 1) return unique[0]!;
  return memoized(memo, `merge ${unique.join(" ")}`, async () => {
    const listings = await join(
      unique.map((root) => trees.read(root)),
      failure,
    );
    // For each name, the entries since the last one that wasn't a directory.
    const runs = new Map<string, TreeEntry[]>();
    for (const listing of listings) {
      for (const entry of listing) {
        const run = runs.get(entry.name);
        if (run && entry.kind === "dir" && run.at(-1)!.kind === "dir") run.push(entry);
        else runs.set(entry.name, [entry]);
      }
    }
    const entries = await join(
      [...runs.values()].map(async (run) => {
        const last = run.at(-1)!;
        if (run.length === 1 || last.kind !== "dir") return last;
        const children = run.map((entry) => (entry as { hash: Hash }).hash);
        return { ...last, hash: await merge_trees(trees, children, memo, failure) };
      }),
      failure,
    );
    return trees.write(entries);
  });
}

/** A built artifact as the tree entry `name`. */
export function to_entry(name: string, built: Built): TreeEntry {
  switch (built.kind) {
    case "file":
      return { name, kind: "file", mode: built.mode, size: built.size, hash: built.hash };
    case "symlink":
      return { name, kind: "symlink", mode: 0o777, target: built.target };
    case "tree":
      return { name, kind: "dir", mode: ROOT_MODE, hash: built.hash };
  }
}

function from_entry(entry: TreeEntry, packs: readonly PackRef[]): Built {
  switch (entry.kind) {
    case "file":
      return { kind: "file", hash: entry.hash, size: entry.size, mode: entry.mode, packs };
    case "symlink":
      return { kind: "symlink", target: entry.target, packs };
    case "dir":
      return { kind: "tree", hash: entry.hash, packs };
  }
}

/** The entry named `name` in a sorted listing. */
function find_entry(listing: readonly TreeEntry[], name: string): TreeEntry | undefined {
  let low = 0;
  let high = listing.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    const order = compareNames(listing[mid]!.name, name);
    if (order === 0) return listing[mid];
    if (order < 0) low = mid + 1;
    else high = mid;
  }
  return undefined;
}

/**
 * Walks `names` from a built artifact without following symlinks.
 * `depth` is how many names it got through: all of them if the path
 * exists, and otherwise `found` is the last thing it reached, a tree
 * lacking the next name or something that isn't a tree.
 */
export async function lookup(
  trees: Trees,
  built: Built,
  names: readonly string[],
): Promise<{ found: Built; entry: TreeEntry | undefined; depth: number }> {
  let found = built;
  let entry: TreeEntry | undefined;
  for (const [depth, name] of names.entries()) {
    if (found.kind !== "tree") return { found, entry, depth };
    const next = find_entry(await trees.read(found.hash), name);
    if (!next) return { found, entry, depth };
    entry = next;
    found = from_entry(next, found.packs);
  }
  return { found, entry, depth: names.length };
}

const split = (path: string) => path.split("/").filter(Boolean);

function describe(entry: TreeEntry | undefined): string {
  const mode = (entry?.mode ?? ROOT_MODE).toString(8).padStart(4, "0");
  if (!entry || entry.kind === "dir") return `directory, mode ${mode}`;
  if (entry.kind === "symlink") return `symlink to ${JSON.stringify(entry.target)}`;
  return `file, mode ${mode}, ${entry.size} bytes, sha256 ${entry.hash.slice(0, 12)}…`;
}

/**
 * Builds an artifact and everything it depends on: files are hashed and
 * stored, trees are merged, and exec steps run unless the store already has
 * their output. Each artifact is built once, however often it appears.
 * Build a whole graph in one call, then use the result.
 *
 * A cached result is trusted to be whole, so its files are only read when
 * something needs them. If that finds one missing or damaged, the build
 * starts over, checking every cached result and rebuilding those with files missing.
 */
export async function build(artifact: Artifact, options: BuildOptions): Promise<BuildResult> {
  try {
    return await build_once(artifact, options, false);
  } catch (error) {
    if (options.shell || !lost_object(error)) throw error;
    options.signal?.throwIfAborted();
    return build_once(artifact, options, true);
  }
}

/** Whether a build failed for want of an object, perhaps while running a step. */
function lost_object(error: unknown): boolean {
  for (let cause = error; cause instanceof Error; cause = cause.cause)
    if (cause instanceof MissingObject) return true;
  return false;
}

/** Whether the store has every directory and file of a cached result. */
async function is_whole(store: Store, trees: Trees, built: Built, signal: AbortSignal) {
  const read = files(store, built.packs, signal);
  const visit = async (entry: TreeEntry): Promise<void> => {
    if (entry.kind === "file") await read(entry.hash, entry.size);
    if (entry.kind === "dir")
      for (const child of await trees.read(entry.hash, signal)) await visit(child);
  };
  try {
    await visit(to_entry("out", built));
    return true;
  } catch (error) {
    if (error instanceof MissingObject) return false;
    throw error;
  }
}

async function build_once(
  artifact: Artifact,
  options: BuildOptions,
  verify: boolean,
): Promise<BuildResult> {
  const { store, scratch, executor = machineExecutor, onProgress, shell } = options;
  const failure = new AbortController();
  const signal = options.signal
    ? AbortSignal.any([options.signal, failure.signal])
    : failure.signal;
  signal.throwIfAborted();
  const trees = store_trees(store, signal);
  // Disk and read on a completed result outlive the build signal.
  const active: Trees = { read: (hash) => trees.read(hash, signal), write: trees.write };
  const limit = limiter(options.jobs ?? 1, failure);
  const downloads = limiter(DOWNLOADS, failure);
  const memo = new WeakMap<object, Promise<Built>>();
  const steps = new Map<Hash, Promise<Built>>();
  // One memo for both operations; its keys name the operation.
  const combined: Combined = new Map();
  const union_of = (roots: readonly Hash[]) => union_trees(active, roots, combined, failure);
  const merge_of = (roots: readonly Hash[]) => merge_trees(active, roots, combined, failure);

  // For errors: the step, download or host path an entry in an artifact came
  // from, or undefined for one written literally, such as file().
  const origin = async (value: Artifact, names: readonly string[]): Promise<string | undefined> => {
    const source = value.source;
    switch (source.kind) {
      case "exec": {
        const what = source.label ?? source.argv.join(" ");
        return what.length > 60 ? `${what.slice(0, 59)}…` : what;
      }
      case "fetch":
      case "host":
        return source.url.href;
      case "prebuilt":
        return `prebuilt(${source.hash.slice(0, 12)}…)`;
      case "derive":
        return origin(await derived(source), names);
      case "image": {
        const from = await origin(source.image, []);
        return from ? `the image ${from}` : undefined;
      }
      case "select":
        return origin(source.tree, [...split(source.path), ...names]);
      case "union":
      case "merge":
        for (const tree of [...source.trees].reverse()) {
          const { depth } = await lookup(active, await realize(tree), names);
          if (depth === names.length) return origin(tree, names);
        }
        return undefined;
      case "tree": {
        let best: { parts: string[]; artifact: Artifact } | undefined;
        for (const [path, artifact] of source.entries) {
          const parts = split(path);
          if (parts.length > names.length || parts.some((part, i) => part !== names[i])) continue;
          if (!best || parts.length > best.parts.length) best = { parts, artifact };
        }
        if (!best) return undefined;
        return (
          (await origin(best.artifact, names.slice(best.parts.length))) ??
          `tree() at /${best.parts.join("/")}`
        );
      }
      default:
        return undefined;
    }
  };

  const derivations = new WeakMap<object, Promise<Artifact>>();
  /** The artifact a derive() stands for, made once so that its parts are shared. */
  const derived = (source: Artifact["source"] & { kind: "derive" }): Promise<Artifact> => {
    let made = derivations.get(source);
    if (!made) {
      made = (async () => {
        const built = await realize(source.file);
        if (built.kind !== "file")
          throw new TypeError(`derive()'s file is a ${built.kind}, not a file`);
        const blob = await files(store, built.packs, signal)(built.hash, built.size);
        return source.make(await blob.text());
      })();
      derivations.set(source, made);
    }
    return made;
  };

  type Input = {
    readonly name: string;
    readonly artifact: Artifact;
    readonly built: Built;
    readonly at: readonly string[];
  };
  // Turns a conflict into an error saying what each input has at its path.
  const explain = async (
    what: string,
    conflict: TreeConflict,
    inputs: readonly Input[],
    extra: readonly string[][] = [],
  ) => {
    const groups = new Map<string, string[]>();
    const add = (entry: string, from: string) => {
      const group = groups.get(entry);
      if (group) group.push(from);
      else groups.set(entry, [from]);
    };
    for (const input of inputs) {
      const { found, entry, depth } = await lookup(active, input.built, input.at);
      if (depth !== input.at.length) continue;
      const from = await origin(input.artifact, input.at).catch(() => undefined);
      add(describe(entry ?? to_entry("-", found)), from ? `${from} (${input.name})` : input.name);
    }
    for (const [entry, from] of extra) add(entry!, from!);
    if (groups.size < 2)
      for (const entry of conflict.entries)
        if (!groups.has(describe(entry))) add(describe(entry), "?");
    const lines = [...groups].map(([entry, from]) => `  ${entry}\n    from ${from.join(", ")}`);
    return new TypeError(
      `${what}: conflicting entries at /${conflict.path}\n${lines.join("\n")}\n` +
        "Use merge() to let a later tree replace an earlier one's entries.",
    );
  };

  const tree_at = async (value: Artifact, what: string): Promise<Built & { kind: "tree" }> => {
    const built = await realize(value);
    if (built.kind !== "tree") throw new TypeError(`${what} is a ${built.kind}, not a tree`);
    return built;
  };

  const read = (url: URL): Promise<Blob> => {
    if (options.offline && /^https?:$/.test(url.protocol))
      throw new Error(`cannot fetch ${url.href} offline`);
    return downloads(() => platform.read(url, signal));
  };

  const host = async (url: URL): Promise<Built> => {
    if (url.protocol !== "file:") {
      const blob = await read(url);
      const hash = await put_input(store, blob, signal);
      return { kind: "file", hash, size: blob.size, mode: 0o644, packs: [] };
    }
    type Frame = { path: string; entries: TreeEntry[] };
    const stack: Frame[] = [];
    let result: Built | undefined;
    const add = (entry: TreeEntry) => stack.at(-1)!.entries.push(entry);
    const close = async () => {
      const frame = stack.pop()!;
      const hash = await trees.write(frame.entries);
      if (stack.length === 0) result = { kind: "tree", hash, packs: [] };
      else
        add({
          name: frame.path.slice(frame.path.lastIndexOf("/") + 1),
          kind: "dir",
          mode: ROOT_MODE,
          hash,
        });
    };
    for await (const entry of platform.walk(url)) {
      signal.throwIfAborted();
      while (stack.length > 1 && !entry.path.startsWith(`${stack.at(-1)!.path}/`)) await close();
      const name = entry.path.slice(entry.path.lastIndexOf("/") + 1);
      let built: Built | undefined;
      if (entry.kind === "dir") stack.push({ path: entry.path, entries: [] });
      else if (entry.kind === "file") {
        const blob = await entry.read();
        const hash = await put_input(store, blob, signal);
        built = { kind: "file", hash, size: blob.size, mode: entry.mode, packs: [] };
      } else built = { kind: "symlink", target: entry.target, packs: [] };
      if (!built) continue;
      if (entry.path === "") return built;
      add(to_entry(name, built));
    }
    while (stack.length > 0) await close();
    return result!;
  };

  const file = async (source: Artifact["source"] & { kind: "file" | "fetch" }): Promise<Built> => {
    if (source.kind === "fetch") {
      let blob = await store.get(source.hash, signal);
      // Nothing records a download's size, so a cut-off one would go unnoticed.
      if (blob && (await platform.sha256Blob(blob)) !== source.hash) {
        await store.discard?.(source.hash);
        blob = await store.get(source.hash, signal);
      }
      if (!blob) {
        if (!store.writable)
          throw new Error(`read-only store has no file ${source.hash} for ${source.url.href}`);
        blob = await read(source.url);
        signal.throwIfAborted();
        await store.put(blob, source.hash);
      }
      return { kind: "file", hash: source.hash, size: blob.size, mode: source.mode, packs: [] };
    }
    const blob =
      source.data instanceof Blob
        ? source.data
        : new Blob([source.data as Uint8Array<ArrayBuffer>]);
    const hash = await put_input(store, blob, signal);
    return { kind: "file", hash, size: blob.size, mode: source.mode, packs: [] };
  };

  /** Reads an EROFS image into a tree whose files are read from it in place, once per store. */
  const image = async (value: Artifact): Promise<Built> => {
    // The seed is a pinned download. Its digest is enough to look up its
    // root without transferring the entire toolchain on a remote cache hit.
    const file = async () => {
      const built = await realize(value);
      if (built.kind !== "file")
        throw new TypeError(`image()'s argument is a ${built.kind}, not a file`);
      return built;
    };
    const key = await image_key(
      value.source.kind === "fetch" ? value.source.hash : (await file()).hash,
    );
    const record = await read_record(store, key, decodeResult, signal);
    signal.throwIfAborted();
    if (record) {
      const { output, packs } = record;
      if (output.kind !== "dir") throw new TypeError(`cached image ${key} is not a tree`);
      const root = from_entry(output, packs);
      if (!verify || (await is_whole(store, active, root, signal))) return root;
    }
    if (!store.writable) throw new Error(`read-only store has no result for image ${key}`);
    // An image produced inside another pack must also be addressable as
    // a standalone pack before its index can refer to it by hash.
    const built = await file();
    let blob = await store.get(built.hash, signal);
    if (blob && blob.size !== built.size)
      throw await damaged(store, [built.hash], `the image ${built.hash} is damaged`);
    if (!blob) {
      blob = await files(store, built.packs, signal)(built.hash, built.size);
      await store.put(blob, built.hash);
    }
    const listing = await readImage(async (offset, length) => {
      signal.throwIfAborted();
      return new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer());
    });
    // Reading past the end gives zeros, which would pass for the files' bytes.
    if (listing.size > blob.size)
      throw new TypeError(
        `the image ${built.hash} is cut short: it has ${blob.size} of its ${listing.size} bytes`,
      );
    const index = new Map<Hash, Extent[]>();
    const dirs = new Map<string, TreeEntry[]>([["/", []]]);
    const parent_of = (path: string) => dirs.get(path.slice(0, path.lastIndexOf("/")) || "/")!;
    for (const entry of listing.entries) {
      signal.throwIfAborted();
      if (entry.path === "/") continue;
      const name = entry.path.slice(entry.path.lastIndexOf("/") + 1);
      const mode = entry.mode & 0o7777;
      if (entry.type === "directory") {
        dirs.set(entry.path, []);
        parent_of(entry.path).push({ name, kind: "dir", mode, hash: "" });
      } else if (entry.type === "file") {
        const parts = entry.data.map(({ offset, length }) =>
          offset === null ? new Uint8Array(length) : blob.slice(offset, offset + length),
        );
        const hash = await platform.sha256Blob(new Blob(parts as BlobPart[]));
        index.set(
          hash,
          entry.data.map(({ offset, length }) => [offset ?? -1, length] as const),
        );
        parent_of(entry.path).push({ name, kind: "file", mode, size: entry.size, hash });
      } else if (entry.type === "symlink") {
        parent_of(entry.path).push({ name, kind: "symlink", mode: 0o777, target: entry.target });
      } else {
        throw new TypeError(
          `${entry.path} in the image is a ${entry.type}, which a tree can't hold`,
        );
      }
    }
    // Children before parents: the longest paths first.
    const hashes = new Map<string, Hash>();
    for (const path of [...dirs.keys()].sort((a, b) => b.length - a.length)) {
      signal.throwIfAborted();
      const entries = dirs
        .get(path)!
        .map((entry) =>
          entry.kind === "dir"
            ? { ...entry, hash: hashes.get(`${path === "/" ? "" : path}/${entry.name}`)! }
            : entry,
        );
      hashes.set(path, await trees.write(entries));
    }
    const index_hash = await store.put(new Blob([encodeIndex(index)]));
    const packs = [{ pack: built.hash, index: index_hash }];
    const root: Built = { kind: "tree", hash: hashes.get("/")!, packs };
    await record_tree(root);
    await publish(key, encodeResult({ output: to_entry("out", root), packs }));
    return root;
  };

  const publish = async (key: Hash, bytes: Uint8Array<ArrayBuffer>) => {
    signal.throwIfAborted();
    const hash = await store.put(new Blob([bytes]));
    signal.throwIfAborted();
    await store.putRef(key, hash);
  };

  const record_tree = async (built: Built) => {
    if (built.kind !== "tree") return;
    await publish(await locations_key(built.hash), encodeLocations(built.packs));
  };

  const exec = async (value: Exec): Promise<Built> => {
    const what = value.label ?? value.argv.join(" ");
    const root = await tree_at(value.root, `the root of ${what}`);
    const key = await sha256_text(
      JSON.stringify([
        "lowland.build.exec/2",
        executor.identity,
        value.argv,
        value.env,
        value.cwd,
        value.caches.map(([path]) => path),
        root.hash,
      ]),
    );
    options.onStep?.(value, key);
    let step = steps.get(key);
    if (!step) {
      step = (async () => {
        const started = performance.now();
        const cached =
          value === shell?.target ? undefined : await read_record(store, key, decodeResult, signal);
        signal.throwIfAborted();
        const hit = cached && from_entry(cached.output, cached.packs);
        if (hit && (!verify || (await is_whole(store, active, hit, signal)))) {
          onProgress?.({
            type: "done",
            key,
            label: value.label,
            cached: true,
            ms: performance.now() - started,
          });
          return hit;
        }
        if (!store.writable) throw new Error(`read-only store has no result for ${what} (${key})`);
        return limit(async () => {
          signal.throwIfAborted();
          let began = performance.now();
          onProgress?.({ type: "start", key, label: value.label });
          signal.throwIfAborted();
          const step: Step = {
            key,
            label: value.label,
            root,
            argv: value.argv,
            env: value.env,
            cwd: value.cwd,
            caches: value.caches,
          };
          const context: StepContext = {
            store,
            scratch,
            trees: active,
            signal,
            ingest: (pack) => image(fileArtifact(pack)),
            log(chunk) {
              if (!signal.aborted) onProgress?.({ type: "log", key, label: value.label, chunk });
            },
          };
          const run = () => {
            if (!shell || (shell.when !== "on-error" && value !== shell.target))
              return executor.run(step, context);
            // Give the step its own signal, so its machine can outlive a
            // failed build while the shell is open. The caller can always
            // cancel it.
            const lifetime = new AbortController();
            const stop = () => lifetime.abort(signal.reason);
            signal.addEventListener("abort", stop);
            const open = async (guest: Guest, error?: Error) => {
              signal.throwIfAborted();
              signal.removeEventListener("abort", stop);
              if (error) failure.abort(error);
              const opened = performance.now();
              const code = await shell.open(guest, step, error);
              began += performance.now() - opened;
              if (shell.when === "instead") failure.abort(new ShellExit(code));
              if (signal.aborted) stop();
              else signal.addEventListener("abort", stop);
              signal.throwIfAborted();
            };
            return executor.run(step, {
              ...context,
              signal: options.signal
                ? AbortSignal.any([options.signal, lifetime.signal])
                : lifetime.signal,
              shell: { when: shell.when, open },
            });
          };
          const output = await run();
          signal.throwIfAborted();
          await record_tree(output);
          await publish(
            key,
            encodeResult({ output: to_entry("out", output), packs: output.packs }),
          );
          signal.throwIfAborted();
          onProgress?.({
            type: "done",
            key,
            label: value.label,
            cached: false,
            ms: performance.now() - began,
          });
          return output;
        });
      })();
      steps.set(key, step);
    }
    return step;
  };

  const realize_source = async (source: Artifact["source"]): Promise<Built> => {
    switch (source.kind) {
      case "file":
      case "fetch":
        return file(source);
      case "symlink":
        return { kind: "symlink", target: source.target, packs: [] };
      case "host":
        return host(source.url);
      case "prebuilt": {
        const key = await locations_key(source.hash);
        const packs = await read_record(store, key, decodeLocations, signal);
        if (!packs)
          throw new Error(`the store doesn't know where the files of tree ${source.hash} are`);
        return { kind: "tree", hash: source.hash, packs };
      }
      case "derive":
        return realize(await derived(source));
      case "union":
      case "merge": {
        const op = source.kind;
        const parts = await join(
          source.trees.map((tree, i) => tree_at(tree, `${op}() argument ${i}`)),
          failure,
        );
        const roots = parts.map((part) => part.hash);
        let hash: Hash;
        try {
          hash = await (op === "union" ? union_of(roots) : merge_of(roots));
        } catch (error) {
          if (!(error instanceof TreeConflict)) throw error;
          const at = split(error.path);
          const inputs = source.trees.map((artifact, i) => ({
            name: `argument ${i}`,
            artifact,
            built: parts[i]!,
            at,
          }));
          throw await explain("union()", error, inputs);
        }
        return { kind: "tree", hash, packs: normalizePacks(parts.flatMap((part) => part.packs)) };
      }
      case "select": {
        const inner = await realize(source.tree);
        const names = split(source.path);
        const { found, depth } = await lookup(active, inner, names);
        if (depth === names.length) return found;
        const what = (await origin(source.tree, []).catch(() => undefined)) ?? "the tree";
        const reached = `/${names.slice(0, depth).join("/")}`;
        if (found.kind !== "tree") {
          const link = found.kind === "symlink" ? ", and select() doesn't follow symlinks" : "";
          throw new TypeError(
            `select(): ${reached} in ${what} is a ${found.kind}${link}, so it has no ${source.path}`,
          );
        }
        const names_there = (await active.read(found.hash)).map((entry) => entry.name);
        const has =
          names_there.length === 0
            ? "nothing"
            : names_there.slice(0, 10).join(", ") + (names_there.length > 10 ? ", …" : "");
        throw new Error(`select(): ${what} has no ${source.path}; ${reached} has ${has}`);
      }
      case "tree": {
        const built = await join(
          source.entries.map(([, entry]) => realize(entry)),
          failure,
        );
        // A trie of the paths: what is placed at each node, and its children.
        type Node = { built?: Built; path: string; children: Map<string, Node> };
        const top: Node = { path: "/", children: new Map() };
        for (const [i, [path]] of source.entries.entries()) {
          let node = top;
          for (const name of split(path)) {
            let child = node.children.get(name);
            if (!child)
              node.children.set(
                name,
                (child = {
                  path: `${node.path === "/" ? "" : node.path}/${name}`,
                  children: new Map(),
                }),
              );
            node = child;
          }
          node.built = built[i]!;
        }
        const first_leaf = (node: Node): string =>
          node.built ? node.path : first_leaf([...node.children.values()][0]!);
        if (top.built && top.built.kind !== "tree")
          throw new TypeError(`the artifact at / is a ${top.built.kind}, not a tree`);
        // A node's directory: what outer placements left at its path, the
        // tree placed there, and its children, combined strictly. Implicit
        // directories, and a placed tree's root, keep the existing mode.
        const place = async (node: Node, below: Hash | undefined): Promise<Hash> => {
          if (node.built && node.built.kind !== "tree") {
            throw new TypeError(
              `tree(): ${node.path} is a ${node.built.kind}, but ${first_leaf([...node.children.values()][0]!)} is inside it`,
            );
          }
          let base = below;
          if (node.built)
            base = base === undefined ? node.built.hash : await union_of([base, node.built.hash]);
          if (node.children.size === 0) return base ?? trees.write([]);
          const entries = new Map(
            (base === undefined ? [] : await active.read(base)).map((entry) => [entry.name, entry]),
          );
          await join(
            [...node.children].map(async ([name, child]) => {
              const existing = entries.get(name);
              if (child.children.size === 0 && child.built!.kind !== "tree") {
                const entry = to_entry(name, child.built!);
                if (existing && !same_entry(existing, entry))
                  throw new TreeConflict(name, [existing, entry]);
                entries.set(name, entry);
                return;
              }
              if (existing && existing.kind !== "dir") {
                throw new TreeConflict(name, [
                  existing,
                  { name, kind: "dir", mode: ROOT_MODE, hash: "" },
                ]);
              }
              try {
                const hash = await place(child, existing?.hash);
                entries.set(name, { name, kind: "dir", mode: existing?.mode ?? ROOT_MODE, hash });
              } catch (error) {
                throw error instanceof TreeConflict ? error.within(name) : error;
              }
            }),
            failure,
          );
          return active.write(entries.values());
        };
        let hash: Hash;
        try {
          hash = await place(top, undefined);
        } catch (error) {
          if (!(error instanceof TreeConflict)) throw error;
          const at = split(error.path);
          const inputs: Input[] = [];
          const extra: string[][] = [];
          for (const [i, [path, artifact]] of source.entries.entries()) {
            const parts = split(path);
            if (parts.length <= at.length && parts.every((part, j) => part === at[j])) {
              inputs.push({
                name: `tree() entry ${path}`,
                artifact,
                built: built[i]!,
                at: at.slice(parts.length),
              });
            } else if (extra.length === 0 && at.every((part, j) => part === parts[j])) {
              extra.push([describe(undefined), `the directory holding tree() entry ${path}`]);
            }
          }
          throw await explain("tree()", error, inputs, extra);
        }
        return { kind: "tree", hash, packs: normalizePacks(built.flatMap((part) => part.packs)) };
      }
      case "image":
        return image(source.image);
      case "exec":
        return exec(source);
    }
  };

  // Selections of different outputs share the same underlying build.
  const realize = (value: Artifact): Promise<Built> => {
    if (!(value instanceof Artifact)) return Promise.reject(new TypeError("expected an artifact"));
    let built = memo.get(value.source);
    if (!built) {
      // Yield first, so a deep graph doesn't recurse on one stack.
      built = Promise.resolve().then(() => {
        signal.throwIfAborted();
        return realize_source(value.source);
      });
      memo.set(value.source, built);
    }
    return built;
  };

  const realize_all = async () => {
    // Run the shell's step before the rest, so an identical one shares it
    // and nothing beyond its inputs is built for a shell in its place.
    if (shell?.target) await realize(new Artifact(shell.target));
    return realize(artifact);
  };
  const built = await realize_all().catch((error) => {
    // A cancelled sibling can finish unwinding before the original failure.
    signal.throwIfAborted();
    throw error;
  });
  signal.throwIfAborted();
  if (options.whole && !(await is_whole(store, active, built, signal)))
    throw new MissingObject("the store lacks some of the result");
  // Exec and image results already record locations when produced. A
  // composed root needs its own record for prebuilt() to reopen it.
  if (
    store.writable &&
    ["tree", "union", "merge", "select", "host", "derive"].includes(artifact.source.kind)
  )
    await record_tree(built);
  signal.throwIfAborted();
  return {
    kind: built.kind,
    hash: built.kind === "symlink" ? undefined : built.hash,
    target: built.kind === "symlink" ? built.target : undefined,
    store,
    built,
    disk: () => disk(built, store, trees),
    async read(path = "") {
      const names = split(path);
      const { found: at, depth } = await lookup(trees, built, names);
      if (depth < names.length) {
        if (at.kind !== "tree") throw new TypeError(`${path}: a ${at.kind} is on the way`);
        throw new Error(`${path}: no such file`);
      }
      if (at.kind !== "file")
        throw new TypeError(`${path || "the result"} is a ${at.kind}, not a file`);
      return files(store, at.packs)(at.hash, at.size);
    },
  };
}
