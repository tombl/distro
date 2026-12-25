// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { blob_storage, memory_storage } from "../../../../test/storage.ts";
import {
  type Artifact,
  build,
  exec,
  file,
  host,
  merge,
  symlink,
  tree,
} from "../../../build/index.ts";
import { blockDevice, consoleDevice } from "../../../devices/index.ts";
import { bootMachine } from "../../../machine/index.ts";
import { e2fsprogs, erofsUtils, lib } from "../../index.ts";

const contents = tree({
  "/tree/directory": exec({
    root: lib.seed,
    env: lib.BUILD_ENV,
    argv: ["sh", "-ec", "mkdir -m 1777 -p /out/sticky && chmod 750 /out"],
  }),
  "/tree/empty": tree({}),
  "/tree/link": symlink("program/../missing"),
  "/tree/name with a space": file(""),
  "/tree/private": file("x".repeat(10_000), { mode: 0o600 }),
  "/tree/program": file("#!/bin/sh\n", { mode: 0o4755 }),
});

const size = 4 * 1024 ** 2;

test("the kernel unpacks a cpio archive and mounts EROFS and ext4 images of the same tree", async (t) => {
  const { options } = await fixture(t);
  const init = exec({
    label: "init",
    root: tree({
      "/": lib.seed,
      "/init.c": host(new URL("./filesystem.c", import.meta.url)),
    }),
    env: lib.BUILD_ENV,
    argv: ["cc", "-Wall", "-Wextra", "-Werror", "-o", "/out", "/init.c"],
  });
  const archive = await build(
    lib.cpio(tree({ "/": contents, "/init": init, "/dev": tree({}), "/mnt": tree({}) })),
    options,
  );
  const image = await build(lib.erofs(contents), options);
  const disk = await build(lib.ext4(contents, { size }), options);

  let output = "";
  const decoder = new TextDecoder();
  const machine = await bootMachine({
    cpus: 1,
    args: ["quiet"],
    initramfs: [new Uint8Array(await (await archive.read()).arrayBuffer())],
    devices: [
      consoleDevice(
        null,
        new WritableStream({ write: (chunk) => void (output += decoder.decode(chunk)) }),
      ),
      blockDevice(blob_storage(await image.read())),
      blockDevice(
        memory_storage(new Uint8Array(await (await disk.read()).arrayBuffer()), { writable: true }),
      ),
    ],
  });
  t.after(() => machine.close());
  // It powers off by itself.
  assert.deepEqual(await machine.exited, { reason: "poweroff" });

  const listing = (root: string) =>
    [
      "/tree 40755 0:0 0 ",
      "/tree/directory 40755 0:0 0 ",
      "/tree/directory/sticky 41777 0:0 0 ",
      "/tree/empty 40755 0:0 0 ",
      "/tree/link 120777 0:0 0 program/../missing",
      "/tree/name with a space 100644 0:0 0 ",
      "/tree/private 100600 0:0 10000 ",
      "/tree/program 104755 0:0 10 ",
    ].map((line) => `${root}: ${line}`);
  assert.deepEqual(output.replaceAll("\r", "").split("\n").slice(0, -1), [
    ...listing(""),
    ...listing("/mnt"),
    ...listing("/mnt"),
  ]);
  assert.equal((await disk.read()).size, size);

  // Packed again by a different root, the bytes are the same.
  const root = merge(lib.seed, erofsUtils().output, e2fsprogs().output);
  const again = await Promise.all(
    [
      (root?: Artifact) => lib.cpio(contents, { root }),
      (root?: Artifact) => lib.erofs(contents, { root }),
      (root?: Artifact) => lib.ext4(contents, { size, root }),
    ].map((pack) => Promise.all([build(pack(), options), build(pack(root), options)])),
  );
  for (const [usual, other] of again) assert.equal(other.hash, usual.hash);
});

test("an ext4 image needs a size in whole blocks", () => {
  for (const size of [0, 1000, NaN])
    assert.throws(() => lib.ext4(contents, { size }), /^TypeError: an ext4 image's size/);
});
