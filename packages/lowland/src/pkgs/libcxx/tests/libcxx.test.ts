// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { file, tree } from "../../../build/index.ts";
import { busybox, clang, lib, libcxx } from "../../index.ts";

const sources = tree({
  "/library.cc": file(`#include <stdexcept>
void fail() { throw std::out_of_range("thrown in the library"); }
`),
  "/main.cc": file(`#include <iostream>
#include <stdexcept>
void fail();
int main() {
  try {
    fail();
  } catch (const std::exception &error) {
    std::cout << error.what() << "\\n";
  }
}
`),
});

test("a program catches the exceptions of a library", async (t) => {
  const { options } = await fixture(t);
  const root = tree({ "/": lib.install(busybox(), clang(), libcxx()), "/src": sources });
  const guest = await boot(t, root, options);
  const output = await guest.sh(`
    clang++ -fPIC -shared /src/library.cc -o liblibrary.so
    clang++ -fPIC -pie /src/main.cc -L. -llibrary -o main
    LD_LIBRARY_PATH=. ./main
  `);
  assert.equal(output, "thrown in the library\n");
});
