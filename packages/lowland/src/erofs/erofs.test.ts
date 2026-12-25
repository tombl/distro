// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, link, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import {
  type ImageEntry,
  type ImageListing,
  mergeImages,
  mountImage,
  type MountDirectory,
  type MountFile,
  type PackDirectory,
  type PackFile,
  type PackNode,
  packTree,
  type ReadAt,
  readImage,
} from "./index.ts";
import { concatStorage } from "./storage.ts";
import type { BlockStorage } from "../devices/block.ts";
import { memoryStorage } from "../../test/storage.ts";

/** Deterministic pseudo-random bytes. */
function bytes(length: number, seed = length) {
  const out = new Uint8Array(length);
  let state = seed >>> 0 || 1;
  for (let i = 0; i < length; i++) {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    out[i] = state >>> 24;
  }
  return out;
}

const text = (s: string) => new TextEncoder().encode(s);

function reader(source: BlockStorage | Uint8Array | Blob): ReadAt {
  return async (offset, length) => {
    if (source instanceof Uint8Array) return source.slice(offset, offset + length);
    if (source instanceof Blob) {
      return new Uint8Array(await source.slice(offset, offset + length).arrayBuffer());
    }
    const target = new Uint8Array(length);
    await source.read(offset, target);
    return target;
  };
}

async function blob_bytes(blob: Blob) {
  return new Uint8Array(await blob.arrayBuffer());
}

/** Reads a file entry's bytes through its ranges. */
async function contents(read: ReadAt, entry: Extract<ImageEntry, { type: "file" }>) {
  const out = new Uint8Array(entry.size);
  let at = 0;
  for (const range of entry.data) {
    if (range.offset !== null)
      out.set((await read(range.offset, range.length)).subarray(0, range.length), at);
    at += range.length;
  }
  assert.equal(at, entry.size, `${entry.path}: ranges cover the file`);
  return out;
}

const digest = (data: Uint8Array) => createHash("sha256").update(data).digest("hex").slice(0, 16);

/** One line per entry: path, type, mode and contents. */
async function manifest(read: ReadAt, listing: ImageListing): Promise<string[]> {
  const lines = [];
  for (const entry of listing.entries) {
    let detail = "";
    if (entry.type === "file") detail = `${entry.size} ${digest(await contents(read, entry))}`;
    else if (entry.type === "symlink") detail = entry.target;
    else if (entry.type === "directory" && entry.opaque) detail = "opaque";
    lines.push(`${entry.path} ${entry.type} ${entry.mode.toString(8)} ${detail}`.trimEnd());
  }
  return lines;
}

/** The manifest a tree should read back as, in the order readImage lists it. */
function tree_manifest(root: PackDirectory): string[] {
  const lines: string[] = [];
  const visit = (path: string, node: PackNode) => {
    if (node.type === "directory") {
      lines.push(
        `${path} directory ${(node.mode ?? 0o755).toString(8)}${node.opaque ? " opaque" : ""}`,
      );
      const names = Object.keys(node.entries).sort((a, b) =>
        Buffer.compare(Buffer.from(a), Buffer.from(b)),
      );
      for (const name of names)
        visit(
          path === "/" ? `/${name}` : `${path}/${name}`,
          (node.entries as Record<string, PackNode>)[name]!,
        );
    } else if (node.type === "file") {
      const data = node.data as Uint8Array;
      lines.push(`${path} file ${(node.mode ?? 0o644).toString(8)} ${data.length} ${digest(data)}`);
    } else if (node.type === "symlink") lines.push(`${path} symlink 777 ${node.target}`);
    else lines.push(`${path} whiteout 0`);
  };
  visit("/", root);
  return lines;
}

const file = (data: Uint8Array | string, mode?: number): PackFile => ({
  type: "file",
  data: typeof data === "string" ? text(data) : data,
  ...(mode === undefined ? {} : { mode }),
});

function sample_tree(): PackDirectory {
  const shared = file(bytes(7000), 0o755);
  const many: Record<string, PackFile> = {};
  for (let i = 0; i < 300; i++)
    many[`entry-with-a-longish-name-${String(i).padStart(4, "0")}`] = file(`${i}\n`);
  return {
    type: "directory",
    entries: {
      usr: {
        type: "directory",
        entries: {
          bin: {
            type: "directory",
            entries: {
              hello: file(bytes(5000), 0o755),
              setuid: file("#!/bin/sh\n", 0o4755),
              hard1: shared,
              hard2: shared,
            },
          },
          lib: {
            type: "directory",
            mode: 0o700,
            entries: {
              empty: file(""),
              tiny: file("tiny\n"),
              exact: file(bytes(4096)),
              "plus-one": file(bytes(4097)),
              big: file(bytes(300_000)),
              link: { type: "symlink", target: "big" },
              "long-link": { type: "symlink", target: "x/".repeat(200) + "target" },
            },
          },
          share: { type: "directory", entries: many },
          "héllo wörld ☃": file("unicode\n"),
        },
      },
      tmp: { type: "directory", mode: 0o1777, entries: {} },
      gone: { type: "whiteout" },
      hidden: { type: "directory", opaque: true, entries: { visible: file("visible\n") } },
    },
  };
}

test("reads back a packed tree", async () => {
  const tree = sample_tree();
  const image = await blob_bytes(packTree(tree));
  const read = reader(image);
  const listing = await readImage(read);
  assert.equal(listing.blockSize, 4096);
  assert.equal(listing.size, image.length);
  assert.deepEqual(await manifest(read, listing), tree_manifest(tree));

  const by_path = new Map(listing.entries.map((entry) => [entry.path, entry]));
  for (const entry of listing.entries) {
    assert.equal(entry.uid, 0);
    assert.equal(entry.gid, 0);
    assert.equal(entry.mtime, 0);
    assert.deepEqual(entry.xattrs, {});
    // File data is block-aligned and never inline: one range per file.
    if (entry.type === "file" && entry.size) {
      assert.equal(entry.data.length, 1, entry.path);
      assert.equal(entry.data[0]!.offset! % 4096, 0, entry.path);
    }
  }
  assert.equal(by_path.get("/usr/bin/hard1")!.inode, by_path.get("/usr/bin/hard2")!.inode);
  assert.notEqual(by_path.get("/usr/bin/hard1")!.inode, by_path.get("/usr/bin/hello")!.inode);
});

test("packs and mounts reproducibly", async () => {
  const first = await blob_bytes(packTree(sample_tree()));
  // The same tree, built in another order and with a Map.
  const reordered = sample_tree();
  reordered.entries = new Map(Object.entries(reordered.entries).reverse());
  assert.deepEqual(await blob_bytes(packTree(reordered)), first);
  assert.equal(digest(first), digest(await blob_bytes(packTree(sample_tree()))));

  const tree = (): MountDirectory => ({
    type: "directory",
    entries: { a: { type: "file", size: 5000, extents: [{ segment: 0, offset: 4096 }] } },
  });
  const options = { segments: [12_000] };
  assert.deepEqual(mountImage(tree(), options), mountImage(tree(), options));
});

test("mounts files whose bytes lie in other segments", async () => {
  const raw = bytes(10_000, 1);
  const blob = new Blob([bytes(70_000, 2)]);
  const file_bytes = bytes(8192, 3);
  const storage = memoryStorage(file_bytes);
  const segments = [raw, blob, storage];
  const tail = text("the tail");

  const mounted = mountImage(
    {
      type: "directory",
      mtime: 1_700_000_000,
      entries: {
        whole: { type: "file", size: raw.length, extents: [{ segment: 0, offset: 0 }] },
        middle: { type: "file", size: 5000, mode: 0o600, extents: [{ segment: 1, offset: 8192 }] },
        // Two segments, then a hole, then a partial block.
        spliced: {
          type: "file",
          size: 4096 * 3 + 100,
          uid: 1000,
          gid: 100,
          xattrs: { "user.note": text("hello"), "security.capability": bytes(20) },
          extents: [
            { segment: 2, offset: 4096, length: 4096 },
            { segment: 0, offset: 0, length: 4096 },
            { segment: 0, offset: null, length: 4096 },
            { segment: 1, offset: 65536 },
          ],
        },
        tailed: {
          type: "file",
          size: 8192 + tail.length,
          extents: [{ segment: 1, offset: 0, length: 8192 }],
          tail,
        },
        small: { type: "file", size: 3, extents: [], tail: text("abc") },
        empty: { type: "file", size: 0, extents: [] },
        dir: {
          type: "directory",
          mode: 0o750,
          entries: {
            link: { type: "symlink", target: "../whole" },
            fifo: { type: "fifo" },
            tty: { type: "char-device", rdev: (4 << 8) | 1 },
          },
        },
      },
    },
    { segments: [raw.length, blob.size, storage.capacity] },
  );
  assert.equal(mounted.metadata.length % 4096, 0);
  assert.deepEqual(
    mounted.segments.map((s) => s.length),
    [12_288, 73_728, 8192],
  );
  assert.equal(mounted.segments[0]!.offset, mounted.metadata.length);
  assert.equal(mounted.segments[2]!.offset + 8192, mounted.size);

  const disk = concatStorage([mounted.metadata, ...segments]);
  assert.equal(disk.capacity, mounted.size);
  const read = reader(disk);
  const listing = await readImage(read);
  assert.equal(listing.size, mounted.size);
  const entries = new Map(listing.entries.map((entry) => [entry.path, entry]));
  const file_at = async (path: string) => {
    const entry = entries.get(path);
    assert.equal(entry?.type, "file", path);
    return contents(read, entry as Extract<ImageEntry, { type: "file" }>);
  };
  const blob_bytes_all = await blob_bytes(blob);
  assert.deepEqual(await file_at("/whole"), raw);
  assert.deepEqual(await file_at("/middle"), blob_bytes_all.subarray(8192, 8192 + 5000));
  const spliced = new Uint8Array(4096 * 3 + 100);
  spliced.set(file_bytes.subarray(4096, 8192), 0);
  spliced.set(raw.subarray(0, 4096), 4096);
  spliced.set(blob_bytes_all.subarray(65536, 65636), 3 * 4096);
  assert.deepEqual(await file_at("/spliced"), spliced);
  assert.deepEqual(
    await file_at("/tailed"),
    new Uint8Array([...blob_bytes_all.subarray(0, 8192), ...tail]),
  );
  assert.deepEqual(await file_at("/small"), text("abc"));
  assert.deepEqual(await file_at("/empty"), new Uint8Array());

  const root = entries.get("/")!;
  assert.equal(root.mtime, 1_700_000_000);
  const spliced_entry = entries.get("/spliced")!;
  assert.equal(spliced_entry.uid, 1000);
  assert.equal(spliced_entry.gid, 100);
  assert.deepEqual(spliced_entry.xattrs, {
    "security.capability": bytes(20),
    "user.note": text("hello"),
  });
  assert.equal(entries.get("/middle")!.mode, 0o600);
  assert.equal(entries.get("/dir")!.mode, 0o750);
  assert.deepEqual(entries.get("/dir/link"), {
    ...entries.get("/dir/link")!,
    type: "symlink",
    target: "../whole",
  });
  assert.equal(entries.get("/dir/fifo")!.type, "fifo");
  assert.deepEqual(
    (({ type, rdev }) => ({ type, rdev }))(
      entries.get("/dir/tty") as { type: string; rdev: number },
    ),
    { type: "char-device", rdev: (4 << 8) | 1 },
  );
  await disk.close!();
});

test("rejects extents that do not describe the file", () => {
  const mount = (file: Omit<MountFile, "type">) =>
    mountImage(
      { type: "directory", entries: { f: { type: "file", ...file } } },
      { segments: [8192] },
    );
  assert.throws(
    () => mount({ size: 100, extents: [{ segment: 0, offset: 100 }] }),
    /multiples of 4096/,
  );
  assert.throws(
    () => mount({ size: 100, extents: [{ segment: 1, offset: 0 }] }),
    /missing segment 1/,
  );
  assert.throws(
    () => mount({ size: 9000, extents: [{ segment: 0, offset: 0 }] }),
    /past the end of segment 0/,
  );
  assert.throws(
    () =>
      mount({
        size: 5000,
        extents: [
          { segment: 0, offset: 0, length: 100 },
          { segment: 0, offset: 4096 },
        ],
      }),
    /only a file's last extent may be a partial block/,
  );
  assert.throws(
    () => mount({ size: 5000, extents: [{ segment: 0, offset: 0, length: 4096 }] }),
    /cover 4096 of its 5000/,
  );
  assert.throws(
    () => mount({ size: 10, extents: [], tail: text("short") }),
    /tail must be its last 10 bytes/,
  );
  assert.throws(
    () => mountImage({ type: "directory", entries: { "a/b": { type: "fifo" } } }, { segments: [] }),
    /invalid file name/,
  );
});

test("merges layers like overlayfs", async () => {
  const shared = file(bytes(6000, 9));
  const layers: PackDirectory[] = [
    {
      type: "directory",
      entries: {
        etc: { type: "directory", entries: { a: file("a=1\n"), keep: file("kept\n") } },
        usr: {
          type: "directory",
          entries: {
            gone: { type: "directory", entries: { inside: file("deleted\n") } },
            opaque: { type: "directory", entries: { old: file("hidden\n") } },
            "becomes-dir": file("was a file\n"),
            "becomes-file": { type: "directory", entries: { child: file("was a dir\n") } },
            hard1: shared,
            hard2: shared,
            big: file(bytes(100_000, 4)),
          },
        },
      },
    },
    {
      type: "directory",
      mode: 0o711,
      entries: {
        etc: { type: "directory", entries: { a: file("a=2\n"), b: file("b=2\n") } },
        usr: {
          type: "directory",
          entries: {
            gone: { type: "whiteout" },
            never: { type: "whiteout" },
            opaque: { type: "directory", opaque: true, entries: { new: file("visible\n") } },
            "becomes-dir": { type: "directory", entries: { now: file("dir now\n") } },
            "becomes-file": file("file now\n"),
          },
        },
      },
    },
    {
      type: "directory",
      entries: {
        usr: {
          type: "directory",
          entries: { hard2: file("replaces one link\n"), extra: file(bytes(9000, 5)) },
        },
      },
    },
  ];
  const images = layers.map((layer) => packTree(layer));
  const merged = await mergeImages(images.map(reader));
  assert.deepEqual(
    merged.segments.map((s) => s.length),
    images.map((image) => image.size),
  );
  const again = await mergeImages(images.map(reader));
  assert.deepEqual(again.metadata, merged.metadata);

  const disk = concatStorage([merged.metadata, ...images]);
  const read = reader(disk);
  const listing = await readImage(read);
  assert.deepEqual(
    await manifest(read, listing),
    tree_manifest({
      type: "directory",
      mode: 0o755,
      entries: {
        etc: {
          type: "directory",
          entries: { a: file("a=2\n"), b: file("b=2\n"), keep: file("kept\n") },
        },
        usr: {
          type: "directory",
          entries: {
            opaque: { type: "directory", entries: { new: file("visible\n") } },
            "becomes-dir": { type: "directory", entries: { now: file("dir now\n") } },
            "becomes-file": file("file now\n"),
            hard1: shared,
            hard2: file("replaces one link\n"),
            big: file(bytes(100_000, 4)),
            extra: file(bytes(9000, 5)),
          },
        },
      },
    }),
  );
  // The merged metadata is small: it holds no file data.
  assert.ok(merged.metadata.length <= 3 * 4096, `metadata is ${merged.metadata.length} bytes`);
});

test("reads images with other block sizes", async () => {
  const tree = sample_tree();
  for (const blockSize of [512, 16384]) {
    const read = reader(packTree(tree, { blockSize }));
    assert.deepEqual(await manifest(read, await readImage(read)), tree_manifest(tree));
  }
});

test("merges a merged disk again", async () => {
  const a = packTree({
    type: "directory",
    entries: { a: file(bytes(5000, 1)), both: file("a\n") },
  });
  const b = packTree({ type: "directory", entries: { b: file(bytes(9000, 2)) } });
  const c = packTree({ type: "directory", entries: { c: file("c\n"), both: file("c\n") } });
  const ab = await mergeImages([reader(a), reader(b)]);
  const ab_disk = concatStorage([ab.metadata, a, b]);
  const abc = await mergeImages([reader(ab_disk), reader(c)]);
  assert.equal(abc.segments[0]!.length, ab.size);
  const read = reader(concatStorage([abc.metadata, ab_disk, c]));
  assert.deepEqual(
    await manifest(read, await readImage(read)),
    tree_manifest({
      type: "directory",
      entries: {
        a: file(bytes(5000, 1)),
        b: file(bytes(9000, 2)),
        both: file("c\n"),
        c: file("c\n"),
      },
    }),
  );
});

test("keeps hard links within a layer", async () => {
  const shared = file(bytes(5000, 7));
  const image = packTree({ type: "directory", entries: { a: shared, b: shared } });
  const merged = await mergeImages([reader(image)]);
  const listing = await readImage(reader(concatStorage([merged.metadata, image])));
  const [, a, b] = listing.entries;
  assert.equal(a!.inode, b!.inode);
});

test("rejects compressed and foreign images", async () => {
  const image = await blob_bytes(packTree(sample_tree()));
  await assert.rejects(readImage(reader(new Uint8Array(8192))), /not an EROFS image/);

  const corrupt = image.slice();
  corrupt[1024 + 16] = 0xff;
  await assert.rejects(readImage(reader(corrupt)), /checksum/);

  // An image that claims LZ4 compression, with a valid checksum.
  const compressed = image.slice();
  const v = new DataView(compressed.buffer);
  v.setUint32(1024 + 80, v.getUint32(1024 + 80, true) | 0x1, true);
  v.setUint32(1024 + 4, superblock_crc(compressed), true);
  await assert.rejects(readImage(reader(compressed)), /compressed EROFS images are not supported/);
  await assert.rejects(
    mergeImages([reader(compressed)]),
    /compressed EROFS images are not supported/,
  );
});

/** The superblock checksum, as erofs-utils computes it. */
function superblock_crc(image: Uint8Array) {
  const block = image.slice(1024, 4096);
  new DataView(block.buffer).setUint32(4, 0, true);
  let crc = 0xffffffff;
  for (const byte of block) {
    crc ^= byte;
    for (let k = 0; k < 8; k++) crc = crc & 1 ? (crc >>> 1) ^ 0x82f63b78 : crc >>> 1;
  }
  return crc >>> 0;
}

// Cross-checks against erofs-utils, when it is installed, as in
// `nix shell nixpkgs#erofs-utils -c node --test test/erofs/erofs.test.ts`.
const erofs_utils = spawnSync("fsck.erofs", ["-V"]).status === 0;

function run(command: string, args: string[]) {
  const result = spawnSync(command, args, { encoding: "utf8" });
  assert.equal(result.status, 0, `${command} ${args.join(" ")}\n${result.stderr}${result.stdout}`);
  return result.stdout;
}

async function scratch(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "lowland-erofs-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

/** Writes a PackDirectory to the host file system. Whiteouts are left out. */
async function materialize(path: string, node: PackDirectory) {
  await mkdir(path, { recursive: true });
  const links = new Map<PackFile, string>();
  for (const [name, child] of Object.entries(node.entries)) {
    const at = join(path, name);
    if (child.type === "directory") await materialize(at, child);
    else if (child.type === "file") {
      const first = links.get(child);
      if (first) await link(first, at);
      else {
        await writeFile(at, child.data as Uint8Array);
        await chmod(at, child.mode ?? 0o644);
        links.set(child, at);
      }
    } else if (child.type === "symlink") await symlink(child.target, at);
  }
  await chmod(path, node.mode ?? 0o755);
}

/**
 * A tree as a host directory can hold it: no whiteouts or opaque markers, and
 * no setuid or setgid bits, which build sandboxes forbid. Hard links stay.
 */
function host_tree(node: PackDirectory, files = new Map<PackFile, PackFile>()): PackDirectory {
  const entries: Record<string, PackNode> = {};
  for (const [name, child] of Object.entries(node.entries)) {
    if (child.type === "whiteout") continue;
    if (child.type === "directory") entries[name] = host_tree(child, files);
    else if (child.type === "file") {
      const copy = files.get(child) ?? { ...child, mode: (child.mode ?? 0o644) & ~0o6000 };
      files.set(child, copy);
      entries[name] = copy;
    } else entries[name] = child;
  }
  return { type: "directory", mode: node.mode, entries };
}

test(
  "agrees with erofs-utils",
  { skip: !erofs_utils && "fsck.erofs is not installed" },
  async (t) => {
    const directory = await scratch(t);
    const tree = host_tree(sample_tree());
    const source = join(directory, "source");
    await materialize(source, tree);

    await t.test("fsck.erofs checks and extracts a packed tree", async () => {
      const path = join(directory, "packed.erofs");
      await writeFile(path, await blob_bytes(packTree(tree)));
      run("fsck.erofs", [path]);
      const extracted = join(directory, "extracted");
      run("fsck.erofs", [`--extract=${extracted}`, "--preserve-perms", path]);
      for (const name of [
        "usr/bin/hello",
        "usr/lib/big",
        "usr/lib/plus-one",
        "usr/héllo wörld ☃",
      ]) {
        assert.deepEqual(
          await readFile(join(extracted, name)),
          await readFile(join(source, name)),
          name,
        );
      }
    });

    const layouts: Record<string, string[]> = {
      inline: [],
      noinline: ["-Enoinline_data"],
      chunked: ["--chunksize=4096", "-Enoinline_data"],
      "chunked-64k": ["--chunksize=65536"],
      extended: ["-Eforce-inode-extended"],
    };
    for (const [name, flags] of Object.entries(layouts)) {
      await t.test(`reads and merges mkfs.erofs ${name} images`, async () => {
        const path = join(directory, `${name}.erofs`);
        run("mkfs.erofs", ["--quiet", "-T0", "--all-root", ...flags, path, source]);
        const image = new Uint8Array(await readFile(path));
        const listing = await readImage(reader(image));
        assert.deepEqual(await manifest(reader(image), listing), tree_manifest(tree));

        // Merge it over a packed layer, then check the one disk with fsck.erofs.
        // erofs-utils 1.9 reads device-0 addresses past the metadata from the
        // wrong device, so it checks the variant without a device table.
        const top = packTree({
          type: "directory",
          entries: { usr: { type: "directory", entries: { top: file("top\n") } } },
        });
        for (const device_table of [true, false]) {
          const merged = await mergeImages([reader(image), reader(top)], {
            deviceTable: device_table,
          });
          const disk = concatStorage([merged.metadata, image, top]);
          const read = reader(disk);
          const lines = await manifest(read, await readImage(read));
          assert.ok(lines.includes(`/usr/top file 644 4 ${digest(text("top\n"))}`));
          assert.deepEqual(
            lines.filter((line) => !line.startsWith("/usr/top ")),
            tree_manifest(tree),
          );
          if (!device_table) {
            const one = join(directory, `${name}.one.erofs`);
            const all = new Uint8Array(disk.capacity);
            await disk.read(0, all);
            await writeFile(one, all);
            run("fsck.erofs", [one]);
            const extracted = join(directory, `${name}.extracted`);
            run("fsck.erofs", [`--extract=${extracted}`, one]);
            assert.deepEqual(
              await readFile(join(extracted, "usr/lib/big")),
              await readFile(join(source, "usr/lib/big")),
            );
            assert.equal(await readFile(join(extracted, "usr/top"), "utf8"), "top\n");
          }
        }
      });
    }

    await t.test("rejects an image mkfs.erofs compressed", async () => {
      const path = join(directory, "lz4.erofs");
      run("mkfs.erofs", ["--quiet", "-T0", "--all-root", "-zlz4", path, source]);
      await assert.rejects(readImage(reader(new Uint8Array(await readFile(path)))), /compressed/);
    });
  },
);
