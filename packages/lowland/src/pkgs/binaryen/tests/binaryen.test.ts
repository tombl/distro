// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { host, tree } from "../../../build/index.ts";
import { binaryen, busybox, clang, lib } from "../../index.ts";

test("--spill-pointers shows a scan of the stack every pointer in use", async (t) => {
  const { options } = await fixture(t);
  const root = tree({
    "/": lib.install(busybox(), clang(), binaryen()),
    "/roots.cc": host(new URL("./roots.cc", import.meta.url)),
  });
  const guest = await boot(t, root, options);
  await guest.sh(`
    clang++ --no-wasm-opt -O2 /roots.cc -o plain
    wasm-opt -g --spill-pointers -O2 plain -o spilled
    chmod +x spilled`);
  const lines = async (program: string) => (await guest.text([program])).trimEnd().split("\n");
  // Without the pass, the program proves nothing unless it misses some.
  const plain = await lines("/tmp/plain");
  assert.ok(plain.includes("main local missed"), plain.join("\n"));
  assert.ok(plain.includes("thread local missed"), plain.join("\n"));
  const spilled = await lines("/tmp/spilled");
  assert.equal(spilled.length, plain.length);
  assert.deepEqual(
    spilled.filter((line) => !line.endsWith(" found")),
    [],
  );
});
