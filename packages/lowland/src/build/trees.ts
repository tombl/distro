// SPDX-License-Identifier: MIT

// How a store keeps a tree of files. A directory is a listing of its entries,
// kept as JSON, that names each file and each directory in it by hash. So a
// directory's hash covers everything below it, and equal ones are kept once.

import type { ImageDirectory, ImageNode } from "../erofs.ts";
import { limiter } from "./limiter.ts";
import { type Hash, sha256, type Store } from "./store.ts";

export interface FileEntry {
  readonly type: "file";
  readonly mode: number;
  readonly size: number;
  readonly hash: Hash;
}

export interface SymlinkEntry {
  readonly type: "symlink";
  readonly target: string;
}

export interface DirectoryEntry {
  readonly type: "directory";
  readonly mode: number;
  readonly hash: Hash;
}

export type Entry = FileEntry | SymlinkEntry | DirectoryEntry;

export type Listing = ReadonlyMap<string, Entry>;

/** A directory that isn't in the store yet. Without a mode, it takes that of any it meets. */
interface NewDirectory {
  readonly type: "directory";
  readonly mode?: undefined;
  readonly entries: ReadonlyMap<string, Entry | NewDirectory>;
}

/** Something to combine, and where it is from. */
export interface Layer<E = Entry | NewDirectory> {
  readonly entry: E;
  readonly from: string;
}

const DEFAULT_MODE = 0o755;
/** How many files to write to the store at a time. */
const WRITES = 16;

type Fields =
  | readonly ["file", mode: number, size: number, hash: Hash]
  | readonly ["symlink", target: string]
  | readonly ["directory", mode: number, hash: Hash];

function to_fields(entry: Entry): Fields {
  switch (entry.type) {
    case "file":
      return ["file", entry.mode, entry.size, entry.hash];
    case "symlink":
      return ["symlink", entry.target];
    case "directory":
      return ["directory", entry.mode, entry.hash];
  }
}

function from_fields(fields: Fields): Entry {
  switch (fields[0]) {
    case "file":
      return { type: "file", mode: fields[1], size: fields[2], hash: fields[3] };
    case "symlink":
      return { type: "symlink", target: fields[1] };
    case "directory":
      return { type: "directory", mode: fields[1], hash: fields[2] };
  }
}

/** An entry as text, which is the same only for equal entries. */
export const encodeEntry = (entry: Entry): string => JSON.stringify(to_fields(entry));
export const decodeEntry = (text: string): Entry => from_fields(JSON.parse(text));

export function describe(entry: Entry | NewDirectory): string {
  if (entry.type === "symlink") return `a link to ${entry.target}`;
  const mode = entry.mode === undefined ? "" : ` with mode ${entry.mode.toString(8)}`;
  return entry.type === "file"
    ? `a file${mode} and hash ${entry.hash.slice(0, 12)}`
    : `a directory${mode}`;
}

/** Puts an entry at a path in otherwise empty directories. */
export function nest(path: readonly string[], entry: Entry): Entry | NewDirectory {
  return path.reduceRight<Entry | NewDirectory>(
    (child, name) => ({ type: "directory", entries: new Map([[name, child]]) }),
    entry,
  );
}

/** Reads and writes trees, for one build. */
export class Trees {
  readonly #store: Store;
  readonly #listings = new Map<Hash, Promise<Listing | undefined>>();
  readonly #whole = new Map<Hash, Promise<boolean>>();
  readonly #write = limiter(WRITES);

  constructor(store: Store) {
    this.#store = store;
  }

  #find(hash: Hash): Promise<Listing | undefined> {
    let listing = this.#listings.get(hash);
    if (!listing) {
      listing = this.#store.get(hash).then(async (blob) => {
        if (!blob) return undefined;
        const bytes = new Uint8Array(await blob.arrayBuffer());
        // A crash can leave a file cut short.
        if ((await sha256(bytes)) !== hash) return undefined;
        const entries: [string, Fields][] = JSON.parse(new TextDecoder().decode(bytes));
        return new Map(entries.map(([name, fields]) => [name, from_fields(fields)]));
      });
      this.#listings.set(hash, listing);
    }
    return listing;
  }

  async read(directory: DirectoryEntry): Promise<Listing> {
    const listing = await this.#find(directory.hash);
    if (!listing) throw new Error(`the store has lost the directory ${directory.hash}`);
    return listing;
  }

  async #read_file({ hash, size }: FileEntry): Promise<Blob | undefined> {
    const blob = await this.#store.get(hash);
    return blob?.size === size ? blob : undefined;
  }

  async write(listing: Listing, mode = DEFAULT_MODE): Promise<DirectoryEntry> {
    const text = JSON.stringify(
      [...listing]
        .map(([name, entry]) => [name, to_fields(entry)] as const)
        .sort(([a], [b]) => (a < b ? -1 : 1)),
    );
    const hash = await this.#write(() => this.#store.put(new Blob([text])));
    this.#listings.set(hash, Promise.resolve(listing));
    return { type: "directory", mode, hash };
  }

  /** Whether the store has all of an entry. */
  async has(entry: Entry): Promise<boolean> {
    if (entry.type === "symlink") return true;
    if (entry.type === "file") return (await this.#read_file(entry)) !== undefined;
    let whole = this.#whole.get(entry.hash);
    if (!whole) {
      whole = this.#find(entry.hash).then(async (listing) => {
        const children = [...(listing?.values() ?? [])].map((child) => this.has(child));
        return listing !== undefined && (await Promise.all(children)).every(Boolean);
      });
      this.#whole.set(entry.hash, whole);
    }
    return whole;
  }

  /** Puts a tree in the store. */
  async save(node: ImageNode): Promise<Entry> {
    if (node.type === "symlink") return node;
    if (node.type === "file") {
      const { data, mode = 0o644 } = node;
      const hash = await this.#write(() => this.#store.put(data));
      return { type: "file", mode, size: data.size, hash };
    }
    const entries = await Promise.all(
      [...node.entries].map(async ([name, child]) => [name, await this.save(child)] as const),
    );
    return this.write(new Map(entries), node.mode);
  }

  /** Reads a tree from the store. Files with the same contents share a blob. */
  async load(directory: DirectoryEntry): Promise<ImageDirectory>;
  async load(entry: Entry): Promise<ImageNode>;
  async load(entry: Entry): Promise<ImageNode> {
    const blobs = new Map<Hash, Promise<Blob | undefined>>();
    const visit = async (entry: Entry): Promise<ImageNode> => {
      if (entry.type === "symlink") return entry;
      if (entry.type === "file") {
        const reading = blobs.get(entry.hash) ?? this.#read_file(entry);
        blobs.set(entry.hash, reading);
        const data = await reading;
        if (!data) throw new Error(`the store has lost the file ${entry.hash}`);
        return { type: "file", mode: entry.mode, data };
      }
      const entries = await Promise.all(
        [...(await this.read(entry))].map(
          async ([name, child]) => [name, await visit(child)] as const,
        ),
      );
      return { type: "directory", mode: entry.mode, entries: new Map(entries) };
    };
    return visit(entry);
  }

  /**
   * Combines directories. Where two of them differ, the later one replaces
   * the other, or it is an error.
   */
  async combine(
    directories: readonly Layer<DirectoryEntry | NewDirectory>[],
    { replace }: { readonly replace: boolean },
    path = "",
  ): Promise<DirectoryEntry> {
    const found = new Map<string, Layer[]>();
    for (const { entry: directory, from } of directories) {
      const listing = "entries" in directory ? directory.entries : await this.read(directory);
      for (const [name, entry] of listing) {
        const layers = found.get(name) ?? [];
        const other = layers.find((layer) => !agree(layer.entry, entry, replace));
        if (other && !replace) {
          throw new Error(
            `/${path}${name} is ${describe(other.entry)} in ${other.from}, but ${describe(entry)} in ${from}`,
          );
        }
        found.set(name, other ? [{ entry, from }] : [...layers, { entry, from }]);
      }
    }
    const entries = await Promise.all(
      [...found].map(async ([name, layers]): Promise<readonly [string, Entry]> => {
        const { entry } = layers.at(-1)!;
        // Entries that agree are equal, or all directories.
        if (entry.type !== "directory") return [name, entry];
        const directories = layers as Layer<DirectoryEntry | NewDirectory>[];
        const first = directories[0]!.entry;
        if (
          "hash" in first &&
          directories.every(
            ({ entry }) =>
              "hash" in entry && entry.hash === first.hash && entry.mode === first.mode,
          )
        )
          return [name, first];
        return [name, await this.combine(directories, { replace }, `${path}${name}/`)];
      }),
    );
    const mode = directories.findLast(({ entry }) => entry.mode !== undefined)?.entry.mode;
    return this.write(new Map(entries), mode);
  }
}

/** Whether two entries at the same path can be combined. */
function agree(a: Entry | NewDirectory, b: Entry | NewDirectory, replace: boolean): boolean {
  if (a.type === "directory" && b.type === "directory")
    return replace || a.mode === undefined || b.mode === undefined || a.mode === b.mode;
  if ("entries" in a || "entries" in b) return false;
  return encodeEntry(a) === encodeEntry(b);
}
