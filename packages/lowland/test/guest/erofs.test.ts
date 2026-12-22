// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { mergeImages, mountImage, packTree, type ReadAt } from "../../src/erofs/index.ts";
import { concatStorage } from "../../src/erofs/storage.ts";
import { guestAgent, MountFlags, SystemError } from "../../src/guest/index.ts";
import { blockDevice } from "../../src/devices/index.ts";
import { bootMachine } from "../../src/machine/index.ts";
import { rootDevice } from "./system.ts";

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const text = (s: string) => new TextEncoder().encode(s);

/** Deterministic pseudo-random bytes. */
function bytes(length: number, seed: number) {
  const out = new Uint8Array(length);
  let state = seed;
  for (let i = 0; i < length; i++) {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    out[i] = state >>> 24;
  }
  return out;
}

const blob_reader =
  (blob: Blob): ReadAt =>
  async (offset, length) =>
    new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer());

test("boots a root with merged EROFS layers and mounted segments", async () => {
  const big = bytes(300_000, 1);
  const base = packTree({
    type: "directory",
    entries: {
      etc: { type: "directory", entries: { "demo.conf": { type: "file", data: text("v=1\n") } } },
      opt: {
        type: "directory",
        entries: {
          demo: {
            type: "directory",
            entries: {
              "hello.txt": { type: "file", data: text("hello from the base layer\n") },
              "big.bin": { type: "file", data: big },
              run: { type: "file", mode: 0o4755, data: text("#!/bin/sh\necho ran\n") },
              link: { type: "symlink", target: "hello.txt" },
              "gone.txt": { type: "file", data: text("deleted by the top layer\n") },
              old: {
                type: "directory",
                entries: { hidden: { type: "file", data: text("hidden\n") } },
              },
            },
          },
        },
      },
    },
  });
  const top = packTree({
    type: "directory",
    entries: {
      etc: { type: "directory", entries: { "demo.conf": { type: "file", data: text("v=2\n") } } },
      opt: {
        type: "directory",
        entries: {
          demo: {
            type: "directory",
            entries: {
              "hello.txt": { type: "file", data: text("hello from the top layer\n") },
              "gone.txt": { type: "whiteout" },
              old: {
                type: "directory",
                opaque: true,
                entries: { new: { type: "file", data: text("new\n") } },
              },
            },
          },
        },
      },
    },
  });
  const merged = await mergeImages([blob_reader(base), blob_reader(top)]);
  const merged_disk = concatStorage([merged.metadata, base, top]);

  // A layer whose files are raw bytes in two segments, one spliced from both.
  const raw = bytes(20_000, 2);
  const other = new Blob([bytes(9000, 3)]);
  const mounted = mountImage(
    {
      type: "directory",
      entries: {
        opt: {
          type: "directory",
          entries: {
            raw: {
              type: "directory",
              entries: {
                "raw.bin": { type: "file", size: raw.length, extents: [{ segment: 0, offset: 0 }] },
                "spliced.bin": {
                  type: "file",
                  size: 8192 + 9000,
                  extents: [
                    { segment: 0, offset: 4096, length: 8192 },
                    { segment: 1, offset: 0 },
                  ],
                },
              },
            },
          },
        },
      },
    },
    { segments: [raw.length, other.size] },
  );
  const mounted_disk = concatStorage([mounted.metadata, raw, other]);

  // The system's own disk, then both layers, each its own EROFS mount.
  const agent = guestAgent();
  await using machine = await bootMachine({
    cpus: 1,
    devices: [
      rootDevice(),
      blockDevice(merged_disk, { serial: "merged" }),
      blockDevice(mounted_disk, { serial: "mounted" }),
      agent,
    ],
  });
  const guest = await agent.init(machine);
  for (const disk of ["root", "merged", "mounted"]) {
    await guest.fs.mkdir(`/layers/${disk}`, { recursive: true });
    await guest.mount(`/dev/disk/by-id/virtio-${disk}`, `/layers/${disk}`, {
      type: "erofs",
      flags: MountFlags.RDONLY,
    });
  }
  await guest.fs.mkdir("/rw");
  await guest.mount("tmpfs", "/rw", { type: "tmpfs" });
  await guest.fs.mkdir("/rw/upper");
  await guest.fs.mkdir("/rw/work");
  await guest.fs.mkdir("/system");
  await guest.mount("overlay", "/system", {
    type: "overlay",
    data: "lowerdir=/layers/mounted:/layers/merged:/layers/root,upperdir=/rw/upper,workdir=/rw/work",
  });
  await guest.enterRoot("/system");
  const { fs } = guest;

  assert.equal(await fs.readTextFile("/etc/demo.conf"), "v=2\n");
  assert.equal(await fs.readTextFile("/opt/demo/hello.txt"), "hello from the top layer\n");
  assert.equal(await fs.readLink("/opt/demo/link"), "hello.txt");
  assert.equal(await fs.readTextFile("/opt/demo/link"), "hello from the top layer\n");
  assert.deepEqual(await fs.readFile("/opt/demo/big.bin"), big);
  assert.equal((await fs.stat("/opt/demo/run")).mode & 0o7777, 0o4755);
  await assert.rejects(
    fs.stat("/opt/demo/gone.txt"),
    (error) => error instanceof SystemError && error.code === "ENOENT",
  );
  const old = [];
  for await (const entry of fs.readDir("/opt/demo/old")) old.push(entry.name);
  assert.deepEqual(old, ["new"]);

  assert.deepEqual(await fs.readFile("/opt/raw/raw.bin"), raw);
  const spliced = new Uint8Array(8192 + 9000);
  spliced.set(raw.subarray(4096, 4096 + 8192));
  spliced.set(new Uint8Array(await other.arrayBuffer()), 8192);
  assert.deepEqual(await fs.readFile("/opt/raw/spliced.bin"), spliced);

  // The guest's own tools read the same bytes, and the base system is still there.
  const result = await guest.run([
    "sh",
    "-c",
    "sha256sum /opt/demo/big.bin /opt/raw/spliced.bin && /opt/demo/run && test -x /bin/busybox",
  ]);
  assert.equal(result.status.code, 0, decode(result.stderr));
  const sha256 = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
  assert.equal(
    decode(result.stdout),
    `${sha256(big)}  /opt/demo/big.bin\n${sha256(spliced)}  /opt/raw/spliced.bin\nran\n`,
  );
});
