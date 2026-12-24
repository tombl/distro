// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  direct_copies,
  direct_copies_supported,
  KernelCopies,
  type UserCopies,
} from "../../src/machine/copy.ts";

// Assembles WebAssembly text with wasm-tools, which the Nix devshell
// provides, without the name section it adds.
function wat(source: string) {
  try {
    const parsed = execFileSync("wasm-tools", ["parse"], { input: source });
    return new Uint8Array(execFileSync("wasm-tools", ["strip", "--all"], { input: parsed }));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error("wasm-tools is not on PATH; run the tests inside `nix develop`");
    }
    throw error;
  }
}

const PAGE = 0x10000;

test("the embedded copy modules are the WebAssembly text beside them", () => {
  const source = readFileSync(new URL("../../src/machine/copy.ts", import.meta.url), "utf8");
  const modules = [
    ...source.matchAll(
      /\/\*\n((?: \*(?: .*)?\n)+) \*\/\nconst (\w+) = new Uint8Array\(\[\n([^\]]*)\]\);/g,
    ),
  ];
  assert.deepEqual(
    modules.map((match) => match[2]),
    ["DIRECT", "TRAMPOLINE", "SHIM"],
  );
  for (const [, comment, name, bytes] of modules) {
    const text = comment!.replace(/^ \*(?: |$)/gm, "");
    const embedded = new Uint8Array((bytes!.match(/0x[0-9a-f]{2}/g) ?? []).map(Number));
    assert.deepEqual(embedded, wat(text), `${name} differs from its text`);
  }
});

test("direct copies give the JS copies' results", { skip: !direct_copies_supported }, () => {
  const kernel = new WebAssembly.Memory({ initial: 2, maximum: 0xffff, shared: true });
  const user = new WebAssembly.Memory({ initial: 1, maximum: 0x10000, shared: true });
  const copies = direct_copies(kernel, user)!;
  const k = () => new Uint8Array(kernel.buffer);
  const u = () => new Uint8Array(user.buffer);
  u().set([1, 2, 3, 4], 100);

  // In bounds: everything copied.
  assert.equal(copies.read(16, 100, 4), 0);
  assert.deepEqual([...k().subarray(16, 20)], [1, 2, 3, 4]);
  assert.equal(copies.write(200, 16, 4), 0);
  assert.deepEqual([...u().subarray(200, 204)], [1, 2, 3, 4]);

  // A user range that runs off the end of user memory copies up to the end.
  u().fill(7, PAGE - 3, PAGE);
  assert.equal(copies.read(32, PAGE - 3, 8), 5);
  assert.deepEqual([...k().subarray(32, 36)], [7, 7, 7, 0]);
  assert.equal(copies.write(PAGE - 2, 16, 8), 6);
  assert.deepEqual([...u().subarray(PAGE - 2, PAGE)], [1, 2]);
  assert.equal(copies.read(32, PAGE, 8), 8);
  assert.equal(copies.read(32, 0xffff_ffff, 8), 8);

  // A kernel range out of bounds copies nothing.
  assert.equal(copies.read(2 * PAGE - 2, 100, 4), 4);
  assert.equal(copies.write(300, 2 * PAGE - 2, 4), 4);
  assert.deepEqual([...u().subarray(300, 304)], [0, 0, 0, 0]);
  assert.equal(copies.read(0xffff_fff0, 100, 32), 32);

  // Zeroing stops at the end of user memory.
  assert.equal(copies.write_zeroes(PAGE - 4, 16), 12);
  assert.deepEqual([...u().subarray(PAGE - 4, PAGE)], [0, 0, 0, 0]);
  assert.equal(copies.write_zeroes(100, 2), 0);
  assert.deepEqual([...u().subarray(100, 104)], [0, 0, 3, 4]);

  // Growth in either memory is seen at once.
  assert.equal(copies.memory_size(), 1);
  user.grow(1);
  assert.equal(copies.memory_size(), 2);
  assert.equal(copies.write_zeroes(PAGE, 16), 0);
  kernel.grow(1);
  assert.equal(copies.read(2 * PAGE, 102, 2), 0);
  assert.deepEqual([...k().subarray(2 * PAGE, 2 * PAGE + 2)], [3, 4]);
});

test(
  "kernel copies leave JS after a user memory's first copies",
  { skip: !direct_copies_supported },
  () => {
    const kernel = new WebAssembly.Memory({ initial: 1, maximum: 0xffff, shared: true });
    const user = new WebAssembly.Memory({ initial: 1, maximum: 0x10000, shared: true });
    let calls = 0;
    let copies: KernelCopies;
    const js: UserCopies = {
      read: () => {
        calls++;
        copies.copied(user);
        return 0;
      },
      write: () => {
        calls++;
        copies.copied(user);
        return 0;
      },
      write_zeroes: () => {
        calls++;
        copies.copied(user);
        return 0;
      },
      memory_size: () => {
        calls++;
        return 1;
      },
    };
    copies = KernelCopies.create(kernel)!;
    copies.bind(js);
    for (let i = 0; i < 16; i++) copies.imports.read(0, 0, 1);
    assert.equal(calls, 16);
    new Uint8Array(user.buffer)[8] = 42;
    assert.equal(copies.imports.read(0, 8, 1), 0);
    assert.equal(copies.imports.write(16, 0, 1), 0);
    assert.equal(copies.imports.write_zeroes(8, 1), 0);
    assert.equal(copies.imports.memory_size(), 1);
    assert.equal(calls, 16);
    assert.equal(new Uint8Array(kernel.buffer)[0], 42);
    assert.equal(new Uint8Array(user.buffer)[16], 42);
    assert.equal(new Uint8Array(user.buffer)[8], 0);

    // A new user memory starts with the JS copies again.
    copies.reset();
    copies.imports.write_zeroes(0, 1);
    assert.equal(calls, 17);
  },
);
