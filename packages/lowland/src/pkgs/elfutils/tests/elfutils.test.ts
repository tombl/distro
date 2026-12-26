// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { type Artifact, exec, host, merge, select, tree } from "../../../build/index.ts";
import { busybox, elfutils, lib } from "../../index.ts";
import pin from "../source.json" with { type: "json" };

/** The tools, with programs for other machines from the source's own tests. */
function system(samples: readonly string[], files: Record<string, Artifact> = {}): Artifact {
  const source = lib.source(pin);
  return tree({
    "/": lib.install(busybox(), elfutils()),
    ...Object.fromEntries(
      samples.map((name) => [`/samples/${name}.bz2`, select(source, `/tests/${name}.bz2`)]),
    ),
    ...files,
  });
}

test("the tools take apart an x86-64 program and an archive", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, system(["testfile14", "testarchive64.a"]), options);
  await guest.sh("bunzip2 -c /samples/testfile14.bz2 >/tmp/prog");

  assert.match(await guest.text(["eu-readelf", "-h", "prog"]), /Machine: +AMD x86-64\n/);
  assert.match(await guest.text(["eu-nm", "prog"]), /^main +\|0+40049c\|GLOBAL\|FUNC/m);
  assert.match(await guest.text(["eu-objdump", "-d", "prog"]), /40049c:\s+53\s+push\s+%rbx\n/);
  assert.equal(await guest.text(["eu-elflint", "--gnu", "prog"]), "No errors\n");

  // Debugging information in a file of its own still leads to the source line.
  assert.equal(
    await guest.sh(`
      cd /tmp
      eu-strip -o stripped -f prog.debug prog
      test "$(wc -c <stripped)" -lt "$(wc -c <prog)"
      eu-addr2line -e stripped 0x40047c
      eu-unstrip -o whole stripped prog.debug
      eu-elfcmp --hash-inexact prog whole && echo same`),
    "/home/drepper/local/elfutils-build/20050425/v.c:11\nsame\n",
  );

  assert.equal(
    await guest.sh(`
      cd /tmp
      bunzip2 -c /samples/testarchive64.a.bz2 >all.a
      eu-ar d all.a bbb.o
      eu-ranlib all.a
      eu-ar t all.a`),
    "/SYM64/\naaa.o\nccc.o\n",
  );
  assert.equal(
    await guest.sh(`
      cd /tmp
      eu-elfcompress -q -o small whole
      eu-readelf -Sz small | grep -c 'ELF ZLIB'
      eu-elfcompress -q -t none -o large small
      eu-elfcmp whole large && echo same
      eu-strip -o none -R '.?(z)debug*' whole 2>&1 | head -n 1`),
    "4\nsame\neu-strip: Unsupported pattern '.?(z)debug*'\n",
  );
});

test("eu-stack shows where a program was when it crashed", async (t) => {
  const { options } = await fixture(t);
  const samples = ["backtrace.i386.core", "backtrace.i386.exec"];
  const guest = await boot(t, system(samples), options);
  // One of the threads ends in a function without debugging information, which
  // makes the tool fail after it has shown everything.
  const output = await guest.sh(`
    cd /tmp
    for file in core exec; do bunzip2 -c /samples/backtrace.i386.$file.bz2 >$file; done
    eu-stack --core core -e exec 2>/dev/null || test $? -eq 1`);
  assert.match(output, /raise\n.* sigusr2\n.* stdarg\n.* backtracegen\n.* start\n/);
  assert.match(output, /pthread_join\n.* main\n.* __libc_start_main\n/);
});

test("eu-strings finds strings, and where they are, in long files", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, system([]), options);
  // The tool reads 64 KiB at a time. One string is longer, and one lies across
  // the end of a part.
  const strings: [number, string][] = [
    [100, "first"],
    [131_070, "across"],
    [140_000, "long ".repeat(40_000)],
    [399_000, "last"],
  ];
  const data = Buffer.alloc(400_000);
  for (const [offset, string] of strings) data.write(string, offset, "latin1");
  await guest.fs.writeFile("/tmp/data", data);
  const expected = strings.map(([offset, string]) => `${`${offset}`.padStart(7)} ${string}\n`);
  assert.equal(await guest.text(["eu-strings", "-t", "d", "data"]), expected.join(""));
  assert.equal(await guest.sh("cat /tmp/data | eu-strings -t d"), expected.join(""));
});

test("a program reads DWARF with libdw and writes an ELF file with libelf", async (t) => {
  const { options } = await fixture(t);
  const lines = exec({
    label: "elfutils-link",
    root: merge(
      lib.seed,
      elfutils().dev,
      tree({ "/lines.c": host(new URL("./lines.c", import.meta.url)) }),
    ),
    env: lib.BUILD_ENV,
    argv: [
      ..."cc -Wall -Wextra -Werror -o /out /lines.c".split(" "),
      ..."-ldw -lelf -llzma -lz -lfts -lobstack".split(" "),
    ],
  });
  const guest = await boot(t, system(["testfile14"], { "/usr/bin/lines": lines }), options);
  assert.equal(
    await guest.sh(`
      cd /tmp
      bunzip2 -c /samples/testfile14.bz2 >prog
      lines prog made.o
      eu-elflint made.o
      eu-strings made.o`),
    "inl1:5\ninl2:10\ncaller:15\ncaller2:22\nmain:28\nNo errors\nmade in a guest\n",
  );
});
