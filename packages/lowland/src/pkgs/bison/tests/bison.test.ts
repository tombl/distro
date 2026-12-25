// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { bison, busybox, clang, lib } from "../../index.ts";

// Subtraction and powers group in opposite directions.
const CALC = String.raw`%{
#include <ctype.h>
#include <stdio.h>
int yylex(void);
void yyerror(const char *message) { printf("%s\n", message); }
%}
%define parse.error detailed
%token NUMBER "number"
%left '-'
%left '*'
%right '^'
%%
input: expression '\n' { printf("%d\n", $1); };
expression: NUMBER
  | expression '-' expression { $$ = $1 - $3; }
  | expression '*' expression { $$ = $1 * $3; }
  | expression '^' expression { $$ = 1; for (int i = 0; i < $3; i++) $$ *= $1; }
  | '(' expression ')' { $$ = $2; };
%%
int yylex(void) {
  int c = getchar();
  if (!isdigit(c)) return c == EOF ? 0 : c;
  ungetc(c, stdin);
  scanf("%d", &yylval);
  return NUMBER;
}
int main(void) { return yyparse(); }
`;

test("bison generates parsers that compile and run", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), clang(), bison()), options);
  assert.match(await guest.text(["bison", "--version"]), /^bison \(GNU Bison\) 3\./);

  await t.test("precedence and errors", async () => {
    await guest.fs.writeTextFile("/tmp/calc.y", CALC);
    const output = await guest.sh(`
      bison -Wall -Werror calc.y
      clang -O1 calc.tab.c -o calc
      echo '100-7-2*3^2^2' | ./calc
      echo '(7-)' | ./calc || true
    `);
    assert.equal(output, "-69\nsyntax error, unexpected ')', expecting number or '('\n");
  });

  await t.test("a conflict it reports", async () => {
    await guest.fs.writeTextFile("/tmp/bad.y", "%%\ne: e '+' e | 'x';\n");
    const { status, stderr } = await guest.run(["bison", "-Werror", "bad.y"], { cwd: "/tmp" });
    assert.equal(status.code, 1);
    assert.match(new TextDecoder().decode(stderr), /1 shift\/reduce conflict/);
  });
});
