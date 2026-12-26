// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox, lib, tokei } from "../../index.ts";

test("tokei counts lines of code by language", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), tokei()), options, { cpus: 2 });
  assert.match(await guest.text(["tokei", "--version"]), /^tokei 15\.0\.0 /);
  await guest.sh(`
    mkdir -p work/src work/target work/vendor
    cd work
    printf '// Says hi.\\nfn main() {\\n\\n    println!("/* hi */");\\n}\\n' > src/main.rs
    printf '/* Two\\n   lines */\\nint x;\\n' > src/x.c
    printf '# A note.\\nprint(1)\\n\\nprint(2)\\n' > script.py
    # Big enough that programs map such files elsewhere.
    seq 20000 | sed 's|.*|int y; // more|' > src/big.c
    cp src/main.rs target/built.rs
    cp src/main.rs vendor/copy.rs
    cp script.py skipped.py
    mkdir .git
    echo target > .gitignore
    echo vendor > .ignore
    echo skipped.py > .tokeignore
  `);

  const count = async (...args: string[]) => {
    const languages = JSON.parse(await guest.text(["tokei", "--output", "json", ...args]));
    return Object.fromEntries(
      Object.entries<{ code: number; comments: number; blanks: number }>(languages)
        .filter(([, { code }]) => code > 0)
        .map(([name, { code, comments, blanks }]) => [name, [code, comments, blanks]]),
    );
  };

  await t.test("code, comments and blank lines, without ignored files", async () => {
    assert.deepEqual(await count("/tmp/work"), {
      C: [20001, 2, 0],
      Python: [2, 1, 1],
      Rust: [3, 1, 1],
      Total: [20006, 4, 2],
    });
  });

  await t.test("--no-ignore counts ignored files too", async () => {
    const all = await count("--no-ignore", "/tmp/work");
    assert.deepEqual(
      [all.Rust, all.Python],
      [
        [9, 3, 3],
        [4, 2, 2],
      ],
    );
  });

  await t.test("--types and --exclude choose files", async () => {
    assert.deepEqual(await count("--types", "C", "--exclude", "big.c", "/tmp/work"), {
      C: [1, 2, 0],
      Total: [1, 2, 0],
    });
  });

  await t.test("the table has a row for each language", async () => {
    const table = await guest.text(["tokei", "/tmp/work"]);
    // Files, lines, code, comments and blanks.
    assert.match(table, /^ C +2 +20003 +20001 +2 +0$/m);
    assert.match(table, /^ Rust +1 +5 +3 +1 +1$/m);
    assert.match(table, /^ Total +4 +20012 +20006 +4 +2$/m);
  });
});
