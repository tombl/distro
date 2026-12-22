// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { file, tree } from "../../../build/index.ts";
import { busybox, clang, lib } from "../../index.ts";

const sources = tree({
  "/answer.c": file("int answer(void) { return 42; }\n"),
  "/main.c": file(`#include <stdio.h>
int answer(void);
int main(void) { printf("%d\\n", answer()); }
`),
  "/caught.cc": file(`#include <iostream>
#include <stdexcept>
#include <vector>
int main() {
  try {
    (void)std::vector<int>{}.at(1);
  } catch (const std::out_of_range &) {
    std::cout << "caught\\n";
  }
}
`),
});

test("clang compiles, archives and links programs that run", async (t) => {
  const { options } = await fixture(t);
  const root = tree({ "/": lib.install(busybox(), clang()), "/src": sources });
  const guest = await boot(t, root, options);
  const version = await guest.text(["clang", "--version"]);
  assert.ok(version.startsWith(`clang version ${clang().version}`), version);

  await t.test("C, through an archive", async () => {
    const output = await guest.sh(`
      clang -O2 -c /src/answer.c
      ar rcs libanswer.a answer.o
      clang -O2 /src/main.c -L. -lanswer -o main
      ./main
    `);
    assert.equal(output, "42\n");
  });

  await t.test("C++, with exceptions", async () => {
    assert.equal(await guest.sh("clang++ -O2 /src/caught.cc -o caught; ./caught"), "caught\n");
  });
});
