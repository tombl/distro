// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { host, merge, tree } from "../../../build/index.ts";
import { clang, lib, ocaml } from "../../index.ts";

const source = (name: string) => host(new URL(`./${name}`, import.meta.url));

test("ocaml compiles and runs programs", async (t) => {
  const { options } = await fixture(t);
  const root = merge(ocaml(), tree({ "/core.ml": source("core.ml") }));
  // More domains than CPUs: waiting for one must not keep the CPU it needs.
  const guest = await boot(t, root, options, { cpus: 2 });

  await t.test("bytecode for ocamlrun", async () => {
    assert.equal(await guest.sh("cp /core.ml . && ocamlc core.ml -o core && ./core"), "ok\n");
  });

  await t.test("a script", async () => {
    assert.equal(await guest.text(["ocaml", "/core.ml"]), "ok\n");
  });

  await t.test("the toplevel", async () => {
    const { stdout, status } = await guest.run(["ocaml", "-noprompt"], {
      input: "let rec f = function 0 -> 1 | n -> n * f (n - 1);;\nf 10;;\nf true;;\n",
    });
    const output = new TextDecoder().decode(stdout);
    assert.equal(status.code, 0);
    assert.match(output, /val f : int -> int = <fun>\n- : int = 3628800\n/);
    assert.match(output, /Error: This expression should not be a boolean literal/);
  });

  await t.test("a lexer and a parser", async () => {
    const output = await guest.sh(`
      cat > lexer.mll <<'END'
      { open Parser }
      rule token = parse
        | ' ' { token lexbuf }
        | ['0'-'9']+ as n { INT (int_of_string n) }
        | '+' { PLUS } | '*' { TIMES } | eof { EOF }
END
      cat > parser.mly <<'END'
%token <int> INT
%token PLUS TIMES EOF
%left PLUS
%left TIMES
%start main
%type <int> main
%%
main: expr EOF { $1 };
expr: INT { $1 } | expr PLUS expr { $1 + $3 } | expr TIMES expr { $1 * $3 };
END
      echo 'let () = print_int (Parser.main Lexer.token (Lexing.from_string "2 + 5 * 8"))' > calc.ml
      ocamllex -q lexer.mll
      ocamlyacc parser.mly
      ocamlc parser.mli parser.ml lexer.ml calc.ml -o calc
      ./calc
    `);
    assert.equal(output, "42");
  });
});

test("ocaml loads libraries with C parts, without a C compiler", async (t) => {
  const { options } = await fixture(t);
  const root = merge(ocaml(), tree({ "/system.ml": source("system.ml") }));
  // Few CPUs, so that a thread that loops often shares one with the tick thread.
  const guest = await boot(t, root, options, { cpus: 2 });
  await guest.sh("ip link set lo up");
  const libraries = ["unix", "threads", "str"].flatMap((name) => ["-I", `+${name}`, `${name}.cma`]);
  assert.equal(await guest.text(["ocaml", ...libraries, "/system.ml"]), "ok\n");
});

test("ocamlc links programs with C, given clang", async (t) => {
  const { options } = await fixture(t);
  const root = merge(lib.install(ocaml(), clang()), tree({ "/system.ml": source("system.ml") }));
  const guest = await boot(t, root, options, { cpus: 4 });

  await t.test("unix, threads and str", async () => {
    const output = await guest.sh(`
      ip link set lo up
      cp /system.ml .
      ocamlc -I +unix -I +threads -I +str unix.cma threads.cma str.cma system.ml -o system
      ./system
    `);
    assert.equal(output, "ok\n");
  });

  await t.test("its own stubs, in a file that needs no ocamlrun", async () => {
    const output = await guest.sh(`
      cat > twice.c <<'END'
#include <caml/mlvalues.h>
value twice(value n) { return Val_long(2 * Long_val(n)); }
END
      echo 'external twice : int -> int = "twice" let () = print_int (twice 21)' > main.ml
      ocamlc -output-complete-exe twice.c main.ml -o main
      mv main /tmp/alone && rm main.*
      PATH=/nowhere /tmp/alone
    `);
    assert.equal(output, "42");
  });
});
