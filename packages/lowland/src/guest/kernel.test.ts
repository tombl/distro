// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { blockDevice } from "../devices/index.ts";
import { read_artifact } from "../../test/artifact.ts";
import { ext4_rootfs, nameless_mount, tmpfs } from "../../test/disks.ts";
import { guest_test, type TestGuest } from "../../test/guest.ts";
import { memory_storage } from "../../test/storage.ts";

/** Copies a program into the guest, and returns a function that expects it to succeed. */
async function install(guest: TestGuest, path: string, program: Uint8Array) {
  await guest.fs.writeFile(path, program);
  await guest.fs.chmod(path, 0o755);
  return async (...args: string[]) => {
    const child = await guest.exec([path, ...args]);
    const errors = new Response(child.stderr).text();
    assert.deepEqual(await child.status, { success: true, code: 0, signal: null }, await errors);
  };
}

guest_test("files in memory and on disks", async (t, fixture) => {
  const guest = await fixture.spawn([
    blockDevice(memory_storage(await read_artifact(ext4_rootfs), { writable: true })),
    blockDevice(memory_storage(new Uint8Array(4 * 1024 * 1024), { writable: true })),
  ]);
  const check = await install(guest, "/tmp/check", await read_artifact(tmpfs));

  await guest.fs.mkdir("/tmp/ext4");
  await guest.mount("/dev/vdb", "/tmp/ext4", { type: "ext4" });
  await t.test("O_DIRECT works on tmpfs", () => check("direct", "/tmp/direct"));
  await t.test("O_DIRECT works on ext4", () => check("direct", "/tmp/ext4/direct"));
  await t.test("O_DIRECT works on a disk", () => check("direct", "/dev/vdc"));

  await t.test("tmpfs has leases", () => check("lease", "/tmp/lease"));
  await t.test("tmpfs finds and punches holes", () => check("holes", "/tmp/holes"));
  await t.test("a sealed memfd keeps its contents", () => check("seals", "-"));
  await t.test("a hole gives its space back to a tmpfs with a size limit", async () => {
    await guest.fs.mkdir("/tmp/small");
    await guest.mount("tmpfs", "/tmp/small", { type: "tmpfs", data: "size=1m" });
    await check("limit", "/tmp/small/file");
  });
  await t.test("tmpfs has immutable and append-only files", () => check("flags", "/tmp/flags"));
});

guest_test("unmounting a file system without a source", async (_, fixture) => {
  const guest = await fixture.spawn();
  const check = await install(guest, "/tmp/check", await read_artifact(nameless_mount));
  await guest.fs.mkdir("/tmp/mount");
  await check("/tmp/mount");
});
