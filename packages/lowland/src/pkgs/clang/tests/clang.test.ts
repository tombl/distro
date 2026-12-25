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
  "/hello.c": file('#include <stdio.h>\nint main(void) { puts("hello"); }\n'),
  "/wait.c": file(
    '#include <stdio.h>\nint main(void) { puts("up"); fflush(stdout); getchar(); puts("done"); }\n',
  ),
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

/** The limit, in 64 KiB pages, on the shared memory a program imports. */
function max_pages(module: Buffer): number {
  // env.memory, kind 2 (a memory), flags 3 (shared, with a maximum).
  let at = module.indexOf(Buffer.from("\x06memory\x02\x03", "latin1"));
  assert.notEqual(at, -1, "no memory import");
  at += 9;
  const leb128 = () => {
    let value = 0;
    for (let shift = 0; ; shift += 7) {
      const byte = module[at++]!;
      value |= (byte & 0x7f) << shift;
      if (byte < 0x80) return value;
    }
  };
  leb128(); // the minimum
  return leb128();
}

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
    for (const flags of ["-O2", "-O2 -flto"]) {
      const output = await guest.sh(`clang++ ${flags} /src/caught.cc -o caught; ./caught`);
      assert.equal(output, "caught\n", flags);
    }
  });

  await t.test("the assembly it writes", async () => {
    const output = await guest.sh(`
      clang++ -O2 -S /src/caught.cc -o caught.s
      clang++ caught.s -o assembled
      ./assembled
    `);
    assert.equal(output, "caught\n");
  });

  await t.test("over a program that is running", async () => {
    const output = await guest.sh(`
      clang /src/wait.c -o program
      mkfifo in out
      exec 3<>in 4<>out
      ./program <&3 >&4 &
      read line <&4 && echo "old $line"
      clang /src/hello.c -o program && ./program
      echo >&3
      read line <&4 && echo "old $line"
      wait $!
    `);
    assert.equal(output, "old up\nhello\nold done\n");
  });

  // The platform's memory limit is only a default: the caller's own flag wins
  // whether or not the link also compiles.
  await t.test("a caller's memory limit", async () => {
    await guest.sh("clang -c /src/hello.c -o hello.o");
    for (const input of ["/src/hello.c", "hello.o"]) {
      for (const [flag, pages] of [
        ["", 4096],
        ["-Wl,--max-memory=1073741824", 16384],
        ["-Xlinker --max-memory=1073741824", 16384],
      ] as const) {
        const head = await guest.sh(
          `clang ${flag} ${input} -o hello; head -c 4096 hello | od -An -v -tx1`,
        );
        assert.equal(
          max_pages(Buffer.from(head.replaceAll(/\s/g, ""), "hex")),
          pages,
          `${flag} ${input}`,
        );
      }
    }
  });
});
