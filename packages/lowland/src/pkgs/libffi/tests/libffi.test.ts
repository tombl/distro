// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { exec, file, host, merge, tree } from "../../../build/index.ts";
import { lib, libffi } from "../../index.ts";
import { src } from "../recipe.ts";

const toolchain = merge(lib.stdenv(), libffi());

test("closures work as callbacks, in other threads, and by the thousand", async (t) => {
  const { options } = await fixture(t);
  const program = exec({
    label: "libffi-closures",
    root: merge(toolchain, tree({ "/closures.c": host(new URL("./closures.c", import.meta.url)) })),
    env: lib.BUILD_ENV,
    argv: ["cc", "-o", "/out", "/closures.c", "-lffi"],
  });
  const guest = await boot(t, tree({ "/closures": program }), options, { cpus: 2 });
  assert.equal(await guest.text(["/closures"]), "closures work\n");
});

/**
 * What a program of libffi's test suite has to print. DejaGnu reads this from
 * its comments, in Tcl, whose escapes come first. The rest is a regular expression.
 */
function expected_output(source: string) {
  let pattern = "";
  for (const [, text] of source.matchAll(/\{ dg-output "((?:[^"\\]|\\.)*)"/g)) {
    pattern += text!.replace(/\\(.)/g, (_, char) => (char === "n" ? "\n" : char));
  }
  return new RegExp(pattern);
}

// What configure would find, of what the programs use.
const CONFIG = file(`
#define HAVE_INTTYPES_H 1
#define HAVE_STDINT_H 1
#define FFI_HIDDEN __attribute__((visibility("hidden")))
`);

// Two programs are for other processors. The ones for Go's closures and for
// vectors aren't here, because this backend has neither.
const COMPILE = `
  mkdir /out
  cd /libffi/testsuite
  grep -LE 'dg-do run \\{ target (powerpc|x86_64)' \
    libffi.call/*.c* libffi.closures/*.c* libffi.complex/*.c libffi.threads/*.c \
    libffi.bhaible/test-*.c > /tmp/programs
  xargs -P "$CORES" -n 1 sh -euc '
    name=$(echo "$1" | tr / -)
    case $1 in *.cc) cc=c++ ;; *) cc=cc ;; esac
    $cc $OPTIMIZATION -w -I/config -I/libffi/include -o "/out/$name.wasm" "$1" -lffi
    cp "$1" "/out/$name"
  ' sh < /tmp/programs
`;

for (const optimization of ["-O0", "-O2"]) {
  test(`libffi passes its own tests, compiled with ${optimization}`, async (t) => {
    const { options } = await fixture(t);
    const programs = exec({
      label: "libffi-tests",
      root: merge(toolchain, tree({ "/libffi": src, "/config/fficonfig.h": CONFIG })),
      env: { ...lib.BUILD_ENV, OPTIMIZATION: optimization },
      argv: ["sh", "-euc", COMPILE],
    });
    const guest = await boot(t, tree({ "/tests": programs }), options, { cpus: 2 });
    let count = 0;
    for await (const { name } of guest.fs.readDir("/tests")) {
      if (name.endsWith(".wasm")) continue;
      count++;
      await t.test(name, async () => {
        const output = await guest.text([`/tests/${name}.wasm`]);
        assert.match(`\n${output}`, expected_output(await guest.fs.readTextFile(`/tests/${name}`)));
        // These print each call twice: as C does it, and as libffi does.
        if (name.startsWith("libffi.bhaible-")) {
          const lines = output.trimEnd().split("\n");
          assert.ok(lines.length > 100);
          for (let i = 0; i < lines.length; i += 2) assert.equal(lines[i], lines[i + 1]);
        }
      });
    }
    assert.ok(count > 260, `only ${count} programs`);
  });
}
