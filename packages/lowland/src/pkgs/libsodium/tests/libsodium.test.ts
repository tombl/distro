// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { library } from "../../../../test/pkgs/library.ts";
import { libsodium } from "../../index.ts";
import pin from "../source.json" with { type: "json" };

test("libsodium checks authenticated encryption and signatures against expected output", async (t) => {
  const { guest, check } = await library(t, libsodium(), pin);
  // Don't let a consumer depend on page protection and find out at runtime.
  const missing = [
    "mlock",
    "munlock",
    "mprotect_readonly",
    "mprotect_readwrite",
    "mprotect_noaccess",
  ];
  let refs = "";
  for (const name of missing) refs += `(void)&sodium_${name};\n`;
  await guest.fs.writeTextFile(
    "/tmp/guards.c",
    `#include <sodium.h>\nvoid guards(void) { ${refs} }`,
  );
  const { status, stderr } = await guest.run(["cc", "-fsyntax-only", "/tmp/guards.c"]);
  assert.equal(status.code, 1);
  const errors = new TextDecoder().decode(stderr);
  for (const name of missing)
    assert.ok(errors.includes(`undeclared identifier 'sodium_${name}'`), errors);

  for (const name of ["secretbox", "secretbox2", "sign"])
    await check([
      '-DTEST_SRCDIR="/src/test/default"',
      "-I/src/test/quirks",
      `/src/test/default/${name}.c`,
    ]);
});
