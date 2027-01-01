// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { build } from "../../src/build/index.ts";
import { diskStore } from "../../src/node/index.ts";
import { system } from "./suites.ts";
import { PROGRAMS, type Program } from "./programs.ts";
import { run_suite, type Results } from "./run.ts";

// CI runs these parts against the recorded results. FULL=1 compares all parts
// with a fresh native run. MATCH and SHARD narrow that comparison.
const quick: Record<Program, string[]> = {
  bash: ["run-alias", "run-arith-for", "run-posixexp", "run-redir"],
  busybox: ["basename", "cut", "du", "echo", "sort", "tr"],
  coreutils: ["tests/mkdir/p-3.sh", "tests/install/basic-1.sh", "tests/sort/sort-compress.sh"],
  diffutils: ["basic", "binary", "cmp", "diff3", "no-newline-at-eof"],
  findutils: [
    "tests/find/exec-plus-last-file.sh",
    "tests/find/name-slash.sh",
    "xargs/testsuite/xargs.posix/sv-bug-20273.exp",
  ],
  gawk: ["intformat", "fieldassign", "fieldwdth"],
  git: ["t0001-init"],
  grep: ["backref", "backref-alt", "bre", "empty", "empty-line", "stack-overflow"],
  jq: ["base64test", "jqtest", "onigtest", "utf8test"],
  make: ["features/comments", "features/conditionals", "features/include", "features/patternrules"],
  sed: [
    "testsuite/cmd-0r.sh",
    "testsuite/compile-errors.sh",
    "testsuite/execute-tests.sh",
    "testsuite/in-place-suffix-backup.sh",
  ],
  tar: ["1", "2", "3", "4", "5", "6"],
};

const known = new Map<string, { status: string; cause: string }>();
let cause = "";
for (const line of readFileSync(new URL("expected.txt", import.meta.url), "utf8").split("\n")) {
  if (!line || line.startsWith("#")) continue;
  if (line.startsWith("[")) cause = line.slice(1, -1);
  else {
    const [, status, name] = /^(\w+) (.+)$/.exec(line)!;
    assert.ok(cause && !known.has(name!), line);
    known.set(name!, { status: status!, cause });
  }
}

function compare(program: Program, guest: Results, native?: Results) {
  const failures = [];
  const tests = new Set([...guest.keys(), ...(native?.keys() ?? [])]);
  assert.ok(tests.size > 0);
  for (const name of tests) {
    const id = `${program}/${name}`;
    const expected = known.get(id);
    const actual = guest.get(name)?.status.toLowerCase() ?? "missing";
    const other = native ? (native.get(name)?.status.toLowerCase() ?? "missing") : "pass";
    const want = expected?.status ?? other;
    // Matching driver errors don't tell us anything about the program.
    if (actual !== "error" && other !== "error" && (actual === want || want === "flaky")) continue;
    const log = other === "error" ? native?.get(name)?.log : guest.get(name)?.log;
    failures.push(
      `${id}: ${actual}, expected ${want} (${expected?.cause ?? "native"})\n${log ?? ""}`,
    );
  }
  assert.equal(failures.length, 0, failures.join("\n"));
}

const full = process.env.FULL === "1";
const [shard, count] = (process.env.SHARD ?? "1/1").split("/").map(Number) as [number, number];
assert.ok(Number.isInteger(shard) && Number.isInteger(count) && shard >= 1 && shard <= count);
for (const [index, program] of PROGRAMS.entries()) {
  if (process.env.SUITE_SHARD && (index % 4) + 1 !== Number(process.env.SUITE_SHARD)) continue;
  test(program, async (t) => {
    const { SUITE_CACHE, SUITE_RUNTIME } = process.env;
    let stamp: string | undefined;
    let inputs: string | undefined;
    if (!full && SUITE_CACHE && SUITE_RUNTIME) {
      // This includes every test helper, patch and runtime dependency. The
      // package jobs have already built the tree, so this is a cache lookup.
      const root = await build(system(program), { store: diskStore(), offline: true });
      inputs = SUITE_RUNTIME + root.hash;
      mkdirSync(SUITE_CACHE, { recursive: true });
      stamp = join(SUITE_CACHE, program);
      if (existsSync(stamp) && readFileSync(stamp, "utf8") === inputs)
        return t.skip("passed with these inputs");
    }
    const match = new RegExp(process.env.MATCH ?? "");
    const select = (parts: string[]) => {
      if (!full) {
        for (const part of quick[program]) assert.ok(parts.includes(part), `missing ${part}`);
        return quick[program];
      }
      return (
        parts
          // These read 8 GiB of holes into a guest's ramfs.
          .filter((part) => program !== "tar" || !["171", "173"].includes(part))
          .filter((part) => match.test(part))
          .filter((_, i) => i % count === shard - 1)
      );
    };
    const native = full ? await run_suite(t, program, "native", select) : undefined;
    const guest = await run_suite(t, program, "guest", select);
    compare(program, guest, native);
    if (stamp && inputs) writeFileSync(stamp, inputs);
  });
}
