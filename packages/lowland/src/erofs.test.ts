// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { openAsBlob } from "node:fs";
import test from "node:test";
import { testAsset } from "../../../scripts/test-assets.ts";
import { network_test } from "../test/assets.ts";
import { guest_test } from "../test/guest.ts";
import { closed_input, collect, console_output, pattern_bytes } from "../test/helpers.ts";
import { type ImageDirectory, type ImageNode, readImage, writeImage } from "./erofs.ts";
import { type GuestAgent, guestAgent } from "./guest/index.ts";
import { blockDevice, bootMachine, consoleDevice } from "./machine/index.ts";

const file = (data: string | Uint8Array<ArrayBuffer>, mode?: number): ImageNode => ({
  type: "file",
  mode,
  data: new Blob([data]),
});
const symlink = (target: string): ImageNode => ({ type: "symlink", target });
const directory = (entries: Record<string, ImageNode>, mode?: number): ImageDirectory => ({
  type: "directory",
  mode,
  entries: new Map(Object.entries(entries)),
});

/** A tree with the shapes that are laid out differently. */
function sample() {
  const large = file(pattern_bytes(300_001));
  return directory({
    empty: file(""),
    large,
    "large again": large,
    block: file(pattern_bytes(4096), 0o600),
    program: file("#!/bin/sh\n", 0o4755),
    // Sorts before "." and "..".
    "-dash": file("dash"),
    "naïve 🐧": file("unicode"),
    many: directory(
      Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`entry-${i}`, file(`${i}`)])),
    ),
    links: directory(
      Object.fromEntries(
        Array.from({ length: 100 }, (_, i) => [`link-${i}`, symlink("x".repeat(1 + i * 40))]),
      ),
    ),
    sticky: directory({ nested: directory({ deep: directory({}) }) }, 0o1777),
  });
}

/** Every path of a tree, with what is there. */
async function list(root: ImageDirectory) {
  const found: Record<string, unknown> = {};
  const visit = async (node: ImageNode, path: string) => {
    if (node.type === "symlink") found[path] = node.target;
    else if (node.type === "directory") {
      found[path] = node.mode ?? 0o755;
      for (const [name, child] of node.entries) await visit(child, `${path}/${name}`);
    } else {
      const data = Buffer.from(await node.data.arrayBuffer());
      found[path] = [node.mode ?? 0o644, data.toString("base64")];
    }
  };
  await visit(root, "");
  return found;
}

test("an image holds the tree it was written from", async () => {
  const image = writeImage(sample());
  assert.equal(image.size % 4096, 0);
  assert.deepEqual(await list(await readImage(image)), await list(sample()));
});

test("the same tree gives the same bytes, in any order", async () => {
  const backwards = (node: ImageNode): ImageNode =>
    node.type === "directory"
      ? {
          ...node,
          entries: new Map([...node.entries].reverse().map(([name, n]) => [name, backwards(n)])),
        }
      : node;
  const files = { b: file("b"), a: file("a"), c: directory({ e: file("e"), d: file("d") }) };
  const [one, two] = [directory(files), backwards(directory(files)) as ImageDirectory];
  const bytes = async (root: ImageDirectory) =>
    new Uint8Array(await writeImage(root).arrayBuffer());
  assert.deepEqual(await bytes(one), await bytes(two));
});

test("files that share a blob share its blocks", () => {
  const large = file(pattern_bytes(1 << 20));
  const once = writeImage(directory({ one: large })).size;
  assert.equal(writeImage(directory({ one: large, two: large })).size, once);
});

test("trees that an image can't hold are errors", () => {
  for (const name of ["", ".", "..", "a/b", "a\0b", "é".repeat(128)])
    assert.throws(() => writeImage(directory({ [name]: file("") })), /invalid file name/);
  assert.throws(() => writeImage(directory({ link: symlink("x".repeat(4096)) })), /too long/);
  assert.throws(() => writeImage(directory({ a: file("", 0o100644) })), /invalid mode/);
  assert.throws(() => writeImage(directory({}), { label: "x".repeat(17) }), /label/);
});

test("mkfs.erofs images can be read", async () => {
  const image = await openAsBlob(await testAsset("plain.erofs"));
  const found = await list(await readImage(image));
  const large = Array.from({ length: 2000 }, (_, i) => `${i + 1}\n`).join("");
  assert.deepEqual(found, {
    "": 0o755,
    "/directory": 0o700,
    "/directory/link": "../small",
    "/empty": [0o644, ""],
    "/large": [0o644, Buffer.from(large).toString("base64")],
    "/small": [0o755, Buffer.from("small\n").toString("base64")],
    "/small again": [0o755, Buffer.from("small\n").toString("base64")],
  });
});

test("images that can't be read are errors", async () => {
  await assert.rejects(readImage(new Blob([new Uint8Array(8192)])), /not an EROFS image/);
  await assert.rejects(readImage(new Blob(["short"])), /cut short/);
  const image = writeImage(sample());
  await assert.rejects(readImage(image.slice(0, 200_000)), /cut short|past the end/);
  const compressed = new Uint8Array(await image.arrayBuffer());
  compressed[1024 + 80] = 1;
  await assert.rejects(readImage(new Blob([compressed])), /compressed/);
});

const block_device = (image: Blob) =>
  blockDevice({
    capacity: image.size,
    async read(offset, target) {
      const bytes = await image.slice(offset, offset + target.byteLength).arrayBuffer();
      target.set(new Uint8Array(bytes));
      return bytes.byteLength;
    },
  });

/** Every path under a guest directory, with what is there, as {@link list} has it. */
async function list_guest({ fs }: GuestAgent, root: string) {
  const found: Record<string, unknown> = {};
  const visit = async (path: string) => {
    const { mode, isDirectory: is_directory, isSymlink: is_symlink } = await fs.lstat(root + path);
    if (is_symlink) found[path] = await fs.readLink(root + path);
    else if (is_directory) {
      found[path] = mode & 0o7777;
      for await (const { name } of fs.readDir(root + path)) await visit(`${path}/${name}`);
    } else {
      const data = Buffer.from(await fs.readFile(root + path));
      found[path] = [mode & 0o7777, data.toString("base64")];
    }
  };
  await visit("");
  return found;
}

guest_test("the kernel reads the same tree", async (_t, fixture) => {
  const guest = await fixture.spawn([block_device(writeImage(sample(), { label: "sample" }))]);
  const script = `
    mkdir /tmp/image
    mount -t erofs -o ro "$(blkid | sed -n '/LABEL="sample"/s/:.*//p')" /tmp/image
    cd /tmp/image
    stat -c '%h %n' . many sticky empty
  `;
  const child = await guest.exec(["sh", "-ec", script]);
  const [links, status] = await Promise.all([collect(child.stdout), child.status]);
  assert.ok(status.success);
  assert.equal(new TextDecoder().decode(links), "5 .\n2 many\n3 sticky\n1 empty\n");
  assert.deepEqual(await list_guest(guest, "/tmp/image"), await list(sample()));
});

test("a machine starts in an image labelled LOWLAND_ROOT", async () => {
  const program: ImageNode = {
    type: "file",
    mode: 0o755,
    data: new Blob([network_test as Uint8Array<ArrayBuffer>]),
  };
  const folders = ["dev", "mnt", "proc", "run", "sys", "tmp"];
  const root = directory({
    ...Object.fromEntries(folders.map((name) => [name, directory({})])),
    bin: directory({ "network-test": program }),
  });
  const agent = guestAgent();
  const machine = await bootMachine({
    cpus: 1,
    plugins: [
      agent,
      block_device(writeImage(root, { label: "LOWLAND_ROOT" })),
      consoleDevice(closed_input(), console_output()),
    ],
  });
  try {
    assert.equal((await agent.fs.stat("/bin/network-test")).size, network_test.byteLength);
    await agent.fs.writeFile("/bin/new", new Uint8Array(1));
    const child = await agent.exec(["/bin/network-test"]);
    assert.equal((await child.status).signal, null);
  } finally {
    machine.close();
    await machine.closed;
  }
});
