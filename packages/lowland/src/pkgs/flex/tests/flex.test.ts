// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { bison, busybox, clang, flex, lib } from "../../index.ts";

const WORDS = String.raw`%option noyywrap
%x COMMENT
%%
"/*"             BEGIN(COMMENT);
<COMMENT>"*/"    BEGIN(INITIAL);
<COMMENT>.|\n    ;
if|else          printf("keyword %s\n", yytext);
[a-z]+           printf("word %s\n", yytext);
[0-9]+/"px"      printf("size %s\n", yytext);
.|\n             ;
%%
int main(void) { return yylex(); }
`;

const LIST_L = String.raw`%option noyywrap
%{
#include "list.tab.h"
%}
%%
[0-9]+  { yylval = atoi(yytext); return NUMBER; }
[,\n]   return *yytext;
`;

const LIST_Y = String.raw`%{
#include <stdio.h>
int yylex(void);
void yyerror(const char *message) { puts(message); }
%}
%token NUMBER
%%
input: list '\n' { printf("%d\n", $1); };
list: NUMBER | list ',' NUMBER { $$ = $1 * 10 + $3; };
%%
int main(void) { return yyparse(); }
`;

test("flex generates scanners that compile and run", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), clang(), bison(), flex()), options);
  assert.equal(await guest.text(["flex", "--version"]), `flex ${flex().version}\n`);
  await guest.fs.writeTextFile("/tmp/words.l", WORDS);

  // -Cf writes full tables, a different path through the generator.
  for (const flags of ["", "-Cf"])
    await t.test(`a scanner ${flags}`, async () => {
      const output = await guest.sh(`
        flex ${flags} words.l
        clang -O1 lex.yy.c -o words
        printf 'if iffy /* else */ 12px 34' | ./words
      `);
      assert.equal(output, "keyword if\nword iffy\nsize 12\nword px\n");
    });

  await t.test("a header, and a parser from bison", async () => {
    await guest.fs.writeTextFile("/tmp/list.l", LIST_L);
    await guest.fs.writeTextFile("/tmp/list.y", LIST_Y);
    const output = await guest.sh(`
      bison -d list.y
      flex --header-file=list.yy.h -o list.yy.c list.l
      echo '#include "list.yy.h"' | clang -fsyntax-only -x c -
      clang -O1 list.tab.c list.yy.c -o list
      echo 4,0,7 | ./list
    `);
    assert.equal(output, "407\n");
  });

  // The filters are processes of their own, and so are their failures.
  await t.test("errors", async () => {
    await guest.fs.writeTextFile("/tmp/bad.l", "%%\n[a-z  ;\n");
    for (const command of [
      ["flex", "bad.l"],
      ["flex", "-o", "/missing/x.c", "words.l"],
    ]) {
      const { status, stderr } = await guest.run(command, { cwd: "/tmp" });
      assert.equal(status.code, 1, command.join(" "));
      assert.notEqual(stderr.length, 0);
    }
  });
});
