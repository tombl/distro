// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import test from "node:test";
import { rootImage } from "../../src/image/index.ts";
import { fileStorage } from "../../src/node/index.ts";
import { canonical_image, scratch_directory, writable_ext4_copy } from "./assets.ts";
import { bootImage } from "./boot.ts";

const decoder = new TextDecoder();
const success = { success: true, code: 0, signal: null };

test("boots the root image with the guest agent", async (t) => {
  const { guest } = await bootImage(t, await rootImage());

  await t.test("runs uname", async () => {
    const result = await guest.run(["uname", "-a"]);
    assert.deepEqual(result.status, success);
    assert.match(decoder.decode(result.stdout), /^Linux /);
  });

  await t.test("runs apk", async () => {
    const result = await guest.run(["apk", "--version"]);
    assert.deepEqual(result.status, success);
    assert.match(decoder.decode(result.stdout), /^apk-tools 3\./);
  });

  await t.test("configures the public repository", async () => {
    const repositories = await guest.fs.readTextFile("/etc/apk/repositories");
    assert.equal(repositories, "http://assets.low.land/apk/wasm32/Packages.adb\n");
    await guest.fs.stat("/etc/apk/keys/site.rsa.pub");
    await guest.fs.stat("/etc/ssl/cert.pem");
  });

  await t.test("mounts it beneath a writable overlay", async () => {
    await guest.fs.writeTextFile("/root/marker", "written\n");
    assert.match(await guest.fs.readTextFile("/proc/mounts"), /^overlay \/ overlay rw/m);
  });
});

test("is the canonical image, read-only", async () => {
  const storage = await rootImage();
  try {
    assert.equal(storage.capacity, (await stat(canonical_image)).size);
    assert.equal(storage.write, undefined);
    assert.equal(storage.writev, undefined);
    assert.equal(storage.flush, undefined);
  } finally {
    await storage.close?.();
  }
});

test("never writes to an image beneath the overlay", async (t) => {
  await using directory = await scratch_directory();
  const path = await writable_ext4_copy(directory.path);
  const before = await readFile(path);
  await t.test("boots it", async (t) => {
    const { guest } = await bootImage(t, await fileStorage(path), { type: "ext4" });
    await guest.fs.writeTextFile("/root/marker", "discarded\n");
    assert.deepEqual((await guest.run(["sync"])).status, success);
  });
  assert.ok(before.equals(await readFile(path)));
});
