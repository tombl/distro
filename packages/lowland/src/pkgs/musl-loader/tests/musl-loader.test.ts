// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { file, tree } from "../../../build/index.ts";
import { busybox, clang, lib, muslLoader } from "../../index.ts";

const sources = tree({
  "/count.c": file("static int calls;\nint count(void) { return ++calls; }\n"),
  "/plugin.c": file("int count(void);\nint plugin(void) { return 10 * count(); }\n"),
  "/main.c": file(`#include <dlfcn.h>
#include <stdio.h>
int count(void);
int main(void) {
  printf("%d\\n", count());
  void *library = dlopen("libplugin.so", RTLD_NOW);
  if (!library) return puts(dlerror());
  printf("%d\\n", ((int (*)(void))dlsym(library, "plugin"))());
  printf("%d\\n", count());
}
`),
});

test("a program shares a library with one that it opens", async (t) => {
  const { options } = await fixture(t);
  const root = tree({ "/": lib.install(busybox(), clang(), muslLoader()), "/src": sources });
  const guest = await boot(t, root, options);
  const output = await guest.sh(`
    clang -fPIC -shared /src/count.c -o libcount.so
    clang -fPIC -shared /src/plugin.c -o libplugin.so
    clang -fPIC -pie /src/main.c -L. -lcount -o main
    LD_LIBRARY_PATH=. ./main
  `);
  assert.equal(output, "1\n20\n3\n");
});
