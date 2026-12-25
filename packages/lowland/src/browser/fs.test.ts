import assert from "node:assert/strict";
import { test } from "node:test";
import { FSError } from "../devices/fs.ts";
import { BrowserFS } from "./fs.ts";

const not_found = () => new DOMException("entry not found", "NotFoundError");

// A held call computes its answer immediately and delivers it once released,
// like a browser whose File System task finished but whose promise has not yet
// been resolved on the calling thread.
let held: { method: string; name: string; gate: Promise<void> } | undefined;

function hold(method: "getDirectoryHandle" | "getFileHandle" | "createWritable", name: string) {
  const gate = Promise.withResolvers<void>();
  held = { method, name, gate: gate.promise };
  return gate.resolve;
}

async function deliver<T>(method: string, name: string, answer: () => T): Promise<T> {
  let result: { value: T } | { error: unknown };
  try {
    result = { value: answer() };
  } catch (error) {
    result = { error };
  }
  if (held?.method === method && held.name === name) {
    const { gate } = held;
    held = undefined;
    await gate;
  }
  if ("error" in result) throw result.error;
  return result.value;
}

// A minimal origin private file system whose handles identify entries rather
// than paths, so a removed directory's handle stays dead as in Firefox/WebKit.
class FakeDirectory {
  readonly kind = "directory";
  readonly children = new Map<string, FakeDirectory | FakeFile>();
  /** Finds names in any case and keeps the one given first, as APFS and NTFS do. */
  readonly ignores_case: boolean;
  removed = false;
  full = false;

  constructor(ignores_case = false) {
    this.ignores_case = ignores_case;
  }

  #key(name: string) {
    if (!this.ignores_case) return name;
    return [...this.children.keys()].find((k) => k.toLowerCase() === name.toLowerCase()) ?? name;
  }

  #entry(name: string, kind: "directory" | "file", create?: boolean) {
    if (this.removed) throw not_found();
    let entry = this.children.get(this.#key(name));
    if (!entry && create) {
      if (this.full) throw new DOMException("disk full", "QuotaExceededError");
      entry =
        kind === "directory" ? new FakeDirectory(this.ignores_case) : new FakeFile(name, this);
      this.children.set(name, entry);
    }
    if (!entry) throw not_found();
    if (entry.kind !== kind) throw new DOMException("wrong kind", "TypeMismatchError");
    return entry;
  }

  getDirectoryHandle(name: string, options?: { create?: boolean }) {
    return deliver("getDirectoryHandle", name, () =>
      this.#entry(name, "directory", options?.create),
    );
  }

  getFileHandle(name: string, options?: { create?: boolean }) {
    return deliver("getFileHandle", name, () => this.#entry(name, "file", options?.create));
  }

  async *entries(): AsyncGenerator<[string, FakeDirectory | FakeFile]> {
    yield* this.children;
  }

  async removeEntry(name: string, options?: { recursive?: boolean }) {
    const entry = this.children.get(this.#key(name));
    if (!entry) throw not_found();
    if (entry.kind === "directory" && entry.children.size && !options?.recursive) {
      throw new DOMException("directory not empty", "InvalidModificationError");
    }
    entry.remove();
    this.children.delete(this.#key(name));
  }

  // Not atomic: a busy file stops it, but what it already removed stays gone.
  remove() {
    for (const [name, child] of this.children) {
      child.remove();
      this.children.delete(name);
    }
    this.removed = true;
  }
}

class FakeFile {
  readonly kind = "file";
  readonly name: string;
  readonly parent: FakeDirectory;
  data = new Uint8Array();
  removed = false;
  busy = false;

  constructor(name: string, parent: FakeDirectory) {
    this.name = name;
    this.parent = parent;
  }

  remove() {
    if (this.busy) throw new DOMException("file is busy", "NoModificationAllowedError");
    this.removed = true;
  }

  async getFile() {
    if (this.removed) throw not_found();
    return new Blob([this.data]);
  }

  createWritable(options?: { keepExistingData?: boolean }) {
    return deliver("createWritable", this.name, () => {
      if (this.removed) throw not_found();
      return new FakeWritable(this, options?.keepExistingData ? this.data : new Uint8Array());
    });
  }
}

// Like FileSystemWritableFileStream, edits a private copy of the file that
// replaces its contents when the stream closes.
class FakeWritable extends WritableStream<Uint8Array> {
  #buffer: Uint8Array<ArrayBuffer>;
  #position = 0;

  constructor(file: FakeFile, initial: Uint8Array) {
    super({
      write: (chunk) => this.#put(chunk),
      close: () => {
        if (file.removed) throw not_found();
        if (file.parent.full) throw new DOMException("disk full", "QuotaExceededError");
        file.data = this.#buffer;
      },
    });
    this.#buffer = initial.slice();
  }

  #put(chunk: Uint8Array) {
    const end = this.#position + chunk.byteLength;
    if (end > this.#buffer.byteLength) {
      const grown = new Uint8Array(end);
      grown.set(this.#buffer);
      this.#buffer = grown;
    }
    this.#buffer.set(chunk, this.#position);
    this.#position = end;
  }

  async seek(position: number) {
    this.#position = position;
  }

  async truncate(size: number) {
    const resized = new Uint8Array(size);
    resized.set(this.#buffer.subarray(0, size));
    this.#buffer = resized;
  }

  async write(data: ArrayBuffer) {
    this.#put(new Uint8Array(data));
  }
}

const context = { mode: 0o755, uid: 0, gid: 0 };

function browser_fs(root = new FakeDirectory()) {
  return new BrowserFS(root as unknown as FileSystemDirectoryHandle);
}

test("a stale negative lookup does not detach a recreated directory's child", async () => {
  const fs = browser_fs();
  const old_directory = await fs.mkdir(fs.root, "d", context);

  // Look up d/y in the old d while y does not exist...
  const release = hold("getDirectoryHandle", "y");
  const lookup = fs.lookup(old_directory, "y");
  // ...while another caller replaces d and creates d/y in the new d.
  const replaced = (async () => {
    await fs.rmdir(fs.root, "d");
    const new_directory = await fs.mkdir(fs.root, "d", context);
    return await fs.create(new_directory, "y", 0, context);
  })();
  await new Promise((resolve) => setTimeout(resolve, 10));
  release();

  assert.equal(await lookup, undefined);
  const { node, handle } = await replaced;
  assert.equal((await fs.read(node, handle, 0n, 1)).byteLength, 0);
});

test("a stale negative lookup does not detach a concurrently created sibling", async () => {
  const fs = browser_fs();
  const directory = await fs.mkdir(fs.root, "d", context);

  // The lookup observes that d/y is absent, but its answer arrives only after
  // another caller has created d/y in the same, still attached, directory.
  const release = hold("getFileHandle", "y");
  const lookup = fs.lookup(directory, "y");
  const created = fs.create(directory, "y", 0, context);
  await new Promise((resolve) => setTimeout(resolve, 10));
  release();

  assert.equal(await lookup, undefined);
  const { node, handle } = await created;
  assert.equal((await fs.read(node, handle, 0n, 1)).byteLength, 0);
});

const text = new TextEncoder();

const fails_with = (code: ConstructorParameters<typeof FSError>[0]) => ({
  errno: new FSError(code).errno,
});

async function contents(fs: BrowserFS, parent: Parameters<BrowserFS["lookup"]>[0], name: string) {
  const node = await fs.lookup(parent, name);
  assert.ok(node);
  const handle = await fs.open(node, 0);
  return new TextDecoder().decode(await fs.read(node, handle, 0n, 64));
}

async function create(
  fs: BrowserFS,
  parent: Parameters<BrowserFS["create"]>[0],
  name: string,
  data: string,
) {
  const created = await fs.create(parent, name, 0, context);
  await fs.write(created.node, created.handle, 0n, text.encode(data));
  return created;
}

test("a failed replacement keeps the old file, its handle and the source", async () => {
  const directory = new FakeDirectory();
  const fs = browser_fs(directory);
  const old = await create(fs, fs.root, "index", "old");
  const next = await create(fs, fs.root, "update", "new");

  directory.full = true;
  await assert.rejects(fs.rename(fs.root, "update", fs.root, "index"), fails_with("ENOSPC"));
  assert.equal(await contents(fs, fs.root, "index"), "old");
  assert.equal(await contents(fs, fs.root, "update"), "new");
  assert.deepEqual(await fs.read(old.node, old.handle, 0n, 64), text.encode("old"));

  directory.full = false;
  await fs.rename(fs.root, "update", fs.root, "index");
  assert.equal(await contents(fs, fs.root, "index"), "new");
  assert.equal(await fs.lookup(fs.root, "update"), undefined);
  await assert.rejects(
    fs.write(old.node, old.handle, 0n, text.encode("stale")),
    fails_with("ENOENT"),
  );
  assert.equal(await fs.lookup(fs.root, "index"), next.node);
});

test("a tab that closes during a replacement leaves both files", async () => {
  const directory = new FakeDirectory();
  const fs = browser_fs(directory);
  await create(fs, fs.root, "index", "old");
  await create(fs, fs.root, "update", "new");

  // The next tab finds the directory as the rename has left it here.
  const release = hold("createWritable", "index");
  const rename = fs.rename(fs.root, "update", fs.root, "index");
  await new Promise((resolve) => setTimeout(resolve, 10));
  const reopened = browser_fs(directory);
  assert.equal(await contents(reopened, reopened.root, "index"), "old");
  assert.equal(await contents(reopened, reopened.root, "update"), "new");
  release();
  await rename;
});

test("a write in progress at the destination finishes before its replacement", async () => {
  const fs = browser_fs();
  const old = await create(fs, fs.root, "index", "");
  await create(fs, fs.root, "update", "new");
  const release = hold("createWritable", "index");
  const write = fs.write(old.node, old.handle, 0n, text.encode("old"));
  const rename = fs.rename(fs.root, "update", fs.root, "index");
  await new Promise((resolve) => setTimeout(resolve, 10));
  release();
  await Promise.all([write, rename]);
  assert.equal(await contents(fs, fs.root, "index"), "new");
});

test("a source that cannot be removed does not undo its replacement", async () => {
  const directory = new FakeDirectory();
  const fs = browser_fs(directory);
  const old = await create(fs, fs.root, "index", "old");
  await create(fs, fs.root, "update", "new");
  (directory.children.get("update") as FakeFile).busy = true;
  await assert.rejects(fs.rename(fs.root, "update", fs.root, "index"), fails_with("EACCES"));
  assert.equal(await contents(fs, fs.root, "index"), "new");
  assert.equal(await contents(fs, fs.root, "update"), "new");
  await assert.rejects(fs.read(old.node, old.handle, 0n, 3), fails_with("ENOENT"));
});

test("a directory that is only partly removed after its copy keeps the copy", async () => {
  const directory = new FakeDirectory();
  const fs = browser_fs(directory);
  const source = await fs.mkdir(fs.root, "d", context);
  await create(fs, source, "first", "1");
  await create(fs, source, "second", "2");
  const files = (directory.children.get("d") as FakeDirectory).children;
  (files.get("second") as FakeFile).busy = true;
  await assert.rejects(fs.rename(fs.root, "d", fs.root, "g"), fails_with("EACCES"));
  const copy = await fs.lookup(fs.root, "g");
  assert.ok(copy);
  assert.equal(await contents(fs, copy, "first"), "1");
  assert.equal(await contents(fs, copy, "second"), "2");
});

// Each case renames between two spellings of one path, on a disk that has the first.
for (const [on_disk, from, to] of [
  ["d/readme", "d/readme", "d/README"],
  ["d/readme", "d/README", "d/readme"],
  ["d/readme", "d/Readme", "d/README"],
  ["d/readme", "d/readme", "D/readme"],
  ["d/readme", "d", "D"],
] as const) {
  test(`renaming ${from} to ${to} keeps ${on_disk} if the disk ignores case`, async () => {
    const directory = new FakeDirectory(true);
    const fs = browser_fs(directory);
    await create(fs, await fs.mkdir(fs.root, "d", context), "readme", "only copy");
    const find = async (path: string) => {
      const names = path.split("/");
      const name = names.pop()!;
      const parent = names.length ? await fs.lookup(fs.root, names[0]!) : fs.root;
      assert.ok(parent);
      return [parent, name] as const;
    };
    await assert.rejects(
      fs.rename(...(await find(from)), ...(await find(to))),
      fails_with("EEXIST"),
    );
    const files = (directory.children.get("d") as FakeDirectory).children;
    assert.equal(new TextDecoder().decode((files.get("readme") as FakeFile).data), "only copy");
  });
}

test("a directory cannot move into itself under another spelling", async () => {
  const directory = new FakeDirectory(true);
  const fs = browser_fs(directory);
  await create(fs, await fs.mkdir(fs.root, "d", context), "file", "data");
  const same = await fs.lookup(fs.root, "D");
  assert.ok(same);
  // Being full ends the copy, which would otherwise go on into itself for ever.
  (directory.children.get("d") as FakeDirectory).full = true;
  await assert.rejects(fs.rename(fs.root, "d", same, "inner"), fails_with("EINVAL"));
  assert.equal(await contents(fs, same, "file"), "data");
});

test("a rename can replace a file whose name differs only by case", async () => {
  const directory = new FakeDirectory();
  const fs = browser_fs(directory);
  await create(fs, fs.root, "readme", "new");
  await fs.rename(fs.root, "readme", fs.root, "Readme");
  await create(fs, fs.root, "README", "old");
  await fs.rename(fs.root, "Readme", fs.root, "README");
  assert.deepEqual([...directory.children.keys()], ["README"]);
  assert.equal(await contents(fs, fs.root, "README"), "new");
});

test("a write during a file rename reaches the renamed file", async () => {
  const fs = browser_fs();
  const { node, handle } = await fs.create(fs.root, "a", 0, context);
  await fs.write(node, handle, 0n, text.encode("old"));

  // Rename copies a to b. While the copy is open, write through a's handle.
  const release = hold("createWritable", "b");
  const rename = fs.rename(fs.root, "a", fs.root, "b");
  await new Promise((resolve) => setTimeout(resolve, 10));
  const write = fs.write(node, handle, 0n, text.encode("new"));
  await new Promise((resolve) => setTimeout(resolve, 10));
  release();

  await rename;
  assert.equal(await write, 3);
  assert.equal(new TextDecoder().decode(await fs.read(node, handle, 0n, 64)), "new");
  assert.equal(await contents(fs, fs.root, "b"), "new");
});

test("a write in flight when a rename starts reaches the renamed file", async () => {
  const fs = browser_fs();
  const { node, handle } = await fs.create(fs.root, "a", 0, context);
  await fs.write(node, handle, 0n, text.encode("old"));

  // The write has opened a's writable but not yet written when rename starts.
  const release = hold("createWritable", "a");
  const write = fs.write(node, handle, 0n, text.encode("new"));
  await new Promise((resolve) => setTimeout(resolve, 10));
  const rename = fs.rename(fs.root, "a", fs.root, "b");
  await new Promise((resolve) => setTimeout(resolve, 10));
  release();

  assert.equal(await write, 3);
  await rename;
  assert.equal(await contents(fs, fs.root, "b"), "new");
});

test("a write during a directory rename reaches the renamed descendant", async () => {
  const fs = browser_fs();
  const directory = await fs.mkdir(fs.root, "d", context);
  const inner = await fs.mkdir(directory, "e", context);
  const { node, handle } = await fs.create(inner, "f", 0, context);
  await fs.write(node, handle, 0n, text.encode("old"));

  // Rename copies d to g, including d/e/f. Write to f while its copy is open.
  const release = hold("createWritable", "f");
  const rename = fs.rename(fs.root, "d", fs.root, "g");
  await new Promise((resolve) => setTimeout(resolve, 10));
  const write = fs.write(node, handle, 0n, text.encode("new"));
  await new Promise((resolve) => setTimeout(resolve, 10));
  release();

  await rename;
  assert.equal(await write, 3);
  const g = await fs.lookup(fs.root, "g");
  assert.ok(g);
  const e = await fs.lookup(g, "e");
  assert.ok(e);
  assert.equal(await contents(fs, e, "f"), "new");
});
