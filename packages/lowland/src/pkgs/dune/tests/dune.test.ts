// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { file, merge, tree } from "../../../build/index.ts";
import { dune } from "../../index.ts";

// A library with C stubs, a program with a lexer, and a test.
const project = tree({
  "/project/dune-project": file("(lang dune 3.25)\n(package (name greet))\n"),
  "/project/src/dune": file(`(library
 (public_name greet)
 (foreign_stubs (language c) (names stubs)))
`),
  "/project/src/stubs.c": file(`#include <caml/mlvalues.h>
value greet_add(value a, value b) { return Val_long(Long_val(a) + Long_val(b)); }
`),
  "/project/src/greet.ml": file(`external add : int -> int -> int = "greet_add"
let hello name = Printf.sprintf "Hello, %s!" name
`),
  "/project/bin/dune": file(`(ocamllex words)
(executable (name main) (libraries greet unix))
`),
  "/project/bin/words.mll": file(`rule count n = parse
  | ['a'-'z']+ { count (Greet.add n 1) lexbuf }
  | eof { n }
  | _ { count n lexbuf }
`),
  "/project/bin/main.ml": file(`let () =
  print_endline (Greet.hello (Unix.getenv "NAME"));
  Printf.printf "%d words\\n" (Words.count 0 (Lexing.from_channel stdin))
`),
  "/project/test/dune": file("(test (name test_greet) (libraries greet))\n"),
  "/project/test/test_greet.ml": file(`let () = print_endline (Greet.hello "test")\n`),
  "/project/test/test_greet.expected": file("Hello, test!\n"),
});

test("dune builds, tests and installs a project", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, merge(dune(), project), options, { cpus: 4 });
  assert.equal(await guest.text(["dune", "--version"]), `${dune().version}\n`);
  await guest.sh("cp -r /project /tmp/project");

  await t.test("runs the program", async () => {
    const output = await guest.sh(
      "cd /tmp/project; echo one two three | NAME=dune dune exec ./bin/main.exe",
    );
    assert.equal(output, "Hello, dune!\n3 words\n");
  });

  await t.test("compares a test's output", async () => {
    await guest.sh("cd /tmp/project; dune test");
    await guest.fs.writeTextFile("/tmp/project/test/test_greet.expected", "Goodbye\n");
    const { status, stderr } = await guest.run(["dune", "test"], { cwd: "/tmp/project" });
    assert.equal(status.code, 1);
    assert.match(new TextDecoder().decode(stderr), /-Goodbye\n\+Hello, test!/);
  });

  await t.test("reports a type error where it is", async () => {
    await guest.fs.writeTextFile("/tmp/project/bin/main.ml", "let () = Greet.hello 3\n");
    const { status, stderr } = await guest.run(["dune", "build"], { cwd: "/tmp/project" });
    assert.equal(status.code, 1);
    assert.match(new TextDecoder().decode(stderr), /File "bin\/main.ml", line 1, characters 21-22/);
  });

  await t.test("installs a library that ocamlc can use", async () => {
    const output = await guest.sh(`
      cd /tmp/project
      dune build -p greet @install
      dune install -p greet --prefix /tmp/prefix 2>/dev/null
      cd /tmp
      echo 'let () = print_int (Greet.add 40 2)' > use.ml
      ocamlc -custom -I prefix/lib/greet greet.cma use.ml -o use
      ./use
    `);
    assert.equal(output, "42");
  });
});
