// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { file, host, merge, tree } from "../../../build/index.ts";
import { dune, lib, menhir } from "../../index.ts";

const project = tree({
  "/project/dune-project": file("(lang dune 3.25)\n(using menhir 3.0)\n"),
  // --table makes a parser that uses the runtime library.
  "/project/dune": file(`(ocamllex lexer)
(menhir (modules calc) (flags --table))
(executable (name main) (libraries menhirLib))
`),
  "/project/calc.mly": host(new URL("./calc.mly", import.meta.url)),
  "/project/lexer.mll": file(`{ open Calc }
rule token = parse
  | [' ' '\\n'] { token lexbuf }
  | ['0'-'9']+ as n { INT (int_of_string n) }
  | '+' { PLUS } | '*' { TIMES } | '(' { LPAREN } | ')' { RPAREN }
  | eof { EOF }
`),
  "/project/main.ml": file(`let () =
  match Calc.main Lexer.token (Lexing.from_channel stdin) with
  | n -> Printf.printf "%d\\n" n
  | exception Calc.Error -> print_endline "syntax error"
`),
});

test("menhir generates parsers", async (t) => {
  const { options } = await fixture(t);
  const root = merge(lib.install(dune(), menhir()), project);
  const guest = await boot(t, root, options, { cpus: 4 });

  await t.test("in a project that dune builds", async () => {
    const output = await guest.sh(`
      cp -r /project project
      cd project
      dune build ./main.exe
      echo '2 + 5 * (3 + 5)' | ./_build/default/main.exe
      echo '2 + * 5' | ./_build/default/main.exe
    `);
    assert.equal(output, "42\nsyntax error\n");
  });

  await t.test("and explains conflicts", async () => {
    const { status, stderr } = await guest.run(
      ["sh", "-c", "grep -v %left /project/calc.mly > bad.mly; menhir --explain bad.mly"],
      { cwd: "/tmp" },
    );
    assert.equal(status.code, 0);
    assert.match(new TextDecoder().decode(stderr), /4 shift\/reduce conflicts were arbitrarily/);
    const explained = await guest.fs.readTextFile("/tmp/bad.conflicts");
    assert.match(explained, /Conflict \(shift\/reduce\) in state \d+/);
  });
});
