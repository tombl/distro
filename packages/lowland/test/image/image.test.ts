// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { open, readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { bootMachine } from "../../src/machine/index.ts";
import { guestAgent, type Mount } from "../../src/guest/index.ts";
import { rootImage } from "../../src/image/index.ts";
import { canonical_image, scratch_directory, writable_ext4_copy } from "./assets.ts";

const decoder = new TextDecoder();
const success = { success: true, code: 0, signal: null };

async function boot(root: Mount) {
  const guest = guestAgent({ mounts: [root] });
  const machine = await bootMachine({ cpus: 1, plugins: [guest] });
  return { guest, machine };
}

test("boots the root image with the guest agent", async (t) => {
  const { guest, machine } = await boot(rootImage());
  await using _ = machine;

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

test("is the root of a mount table, beneath an overlay", () => {
  assert.deepEqual(rootImage(), {
    path: "/",
    source: new URL("../../assets/rootfs.erofs", import.meta.resolve("../../src/image/index.ts")),
    type: "erofs",
    mode: "overlay",
  });
  const blob = new Blob([new ArrayBuffer(4096)]);
  assert.deepEqual(rootImage(blob), { path: "/", source: blob, mode: "overlay" });
});

test("defers opening and identifying custom images until boot", async () => {
  await using handle = await open(canonical_image, "r");
  for (const source of [
    await readFile(canonical_image),
    new ArrayBuffer(4096),
    canonical_image,
    pathToFileURL(canonical_image),
    new URL("https://example.com/app.ext4"),
    handle,
  ]) {
    assert.deepEqual(rootImage(source), { path: "/", source, mode: "overlay" });
  }
});

test("boots an image from a path", async () => {
  const { guest, machine } = await boot(rootImage(canonical_image));
  await using _ = machine;
  assert.deepEqual((await guest.run(["true"])).status, success);
});

test("boots an image from a file URL", async () => {
  const { guest, machine } = await boot(rootImage(pathToFileURL(canonical_image)));
  await using _ = machine;
  assert.deepEqual((await guest.run(["true"])).status, success);
});

test("boots an image from a file handle", async () => {
  await using handle = await open(canonical_image, "r");
  const { guest, machine } = await boot(rootImage(handle));
  await using _ = machine;
  assert.deepEqual((await guest.run(["true"])).status, success);
  assert.match(await guest.fs.readTextFile("/proc/mounts"), /^overlay \/ overlay rw/m);
});

test("boots an image from bytes", async () => {
  const { guest, machine } = await boot(rootImage(await readFile(canonical_image)));
  await using _ = machine;
  assert.deepEqual((await guest.run(["true"])).status, success);
});

test("never writes to the image", async () => {
  await using directory = await scratch_directory();
  const path = await writable_ext4_copy(directory.path);
  const before = await readFile(path);
  {
    const { guest, machine } = await boot(rootImage(path));
    await using _ = machine;
    await guest.fs.writeTextFile("/root/marker", "discarded\n");
    assert.deepEqual((await guest.run(["sync"])).status, success);
  }
  assert.ok(before.equals(await readFile(path)));
});

test("reports the guest's filesystem attempts for unrecognized whole sectors", async () => {
  await assert.rejects(
    boot(rootImage(new Uint8Array(4096))),
    /mounting .*4096 bytes.*tried .*EINVAL/,
  );
});

test("rejects a missing file, partial sector or HTML response before boot", async () => {
  await assert.rejects(boot(rootImage("/no/such/image.erofs")), { code: "ENOENT" });
  await assert.rejects(boot(rootImage(new Uint8Array(4097))), /not a multiple of 512/);
  const page = new Response("<html>", { headers: { "content-type": "text/html" } });
  await assert.rejects(boot(rootImage(page)), /not a disk image.*text\/html/);
});
