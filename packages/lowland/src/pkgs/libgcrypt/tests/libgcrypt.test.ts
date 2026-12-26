// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { suite } from "../../../../test/pkgs/suite.ts";
import { libgpgError } from "../../index.ts";
import pin from "../source.json" with { type: "json" };

// Left out: random and testdrv, which call fork(), and the benchmarks.
const TESTS = [
  "version",
  "t-secmem",
  "mpitests",
  "t-sexp",
  "t-convert",
  "t-mpi-bit",
  "t-mpi-point",
  "t-lock",
  "prime",
  "basic",
  "keygen",
  "pubkey",
  "hmac",
  "hashtest",
  "t-kdf",
  "keygrip",
  "aeswrap",
  "t-kem",
  "t-thread-local",
  "t-fips-service-ind",
  "pkcs1v2",
  "t-rsa-pss",
  "t-rsa-15",
  "t-rsa-testparm",
  "fips186-dsa",
  "dsa-rfc6979",
  "t-dsa",
  "curves",
  "t-ecdsa",
  "t-ed25519",
  "t-cv25519",
  "t-x448",
  "t-ed448",
  "t-mlkem",
];

test("libgcrypt passes its own tests", async (t) => {
  const { options } = await fixture(t);
  const log = await suite(
    pin,
    {
      name: "libgcrypt-check",
      buildDeps: [libgpgError()],
      build: `
        ./configure --disable-doc --disable-asm
        make -j"$CORES" SUBDIRS="compat mpi cipher random src"
        tests="${TESTS.join(" ")}"
        make -j"$CORES" -C tests check TESTS="$tests" noinst_PROGRAMS="$tests" >"$out/log" 2>&1 || { cat "$out/log"; exit 1; }
      `,
    },
    options,
  );
  assert.deepEqual(log.match(/^FAIL.*/gm) ?? [], []);
  assert.deepEqual(log.match(/(?<=^PASS: ).*/gm), TESTS);
});
