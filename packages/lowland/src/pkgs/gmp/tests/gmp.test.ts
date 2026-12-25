// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { suite } from "../../../../test/pkgs/suite.ts";
import { file, host, tree } from "../../../build/index.ts";
import { gmp, lib, m4 } from "../../index.ts";
import { patches } from "../recipe.ts";
import pin from "../source.json" with { type: "json" };

test("gmp passes its own tests", async (t) => {
  const { options } = await fixture(t);
  const nextprime = host(new URL("./nextprime.patch", import.meta.url));
  const log = await suite(
    pin,
    {
      name: "gmp-check",
      src: lib.source(pin, { patches: [...patches, nextprime] }),
      buildDeps: [m4()],
      build: `
        ./configure --disable-shared --enable-cxx --disable-assembly
        make -j"$CORES"
        make -k -j"$CORES" check >"$out/log" 2>&1 || { grep -E "^(FAIL|ERROR|# )|Error [0-9]" "$out/log"; tail -n 60 "$out/log"; exit 1; }
      `,
    },
    options,
  );
  assert.match(log, /^# PASS: +[1-9]/m);
  assert.doesNotMatch(log, /^# (FAIL|ERROR): +[1-9]/m);
});

test("C and C++ programs link with gmp", async (t) => {
  const { options } = await fixture(t);
  const log = await suite(
    pin,
    {
      name: "gmp-program",
      src: tree({
        "/program.c": file(`#include <gmp.h>

int main(void)
{
	mpz_t n, m;

	mpz_init(n);
	mpz_init_set_str(m, "170141183460469231731687303715884105727", 10);
	mpz_fac_ui(n, 200);
	gmp_printf("%Zd\\n", n);
	mpz_tdiv_q(n, n, m);
	gmp_printf("%Zd\\n%d\\n", n, mpz_probab_prime_p(m, 25) > 0);
	return 0;
}
`),
        "/program.cc": file(`#include <gmpxx.h>
#include <iostream>

int main()
{
	mpz_class n("-123456789012345678901234567890");
	std::cout << n * n * n << "\\n";
}
`),
      }),
      buildDeps: [gmp()],
      build: `
        cc -o c program.c -lgmp
        c++ -o cc program.cc -lgmpxx -lgmp
        { ./c; ./cc; } >"$out/log"
      `,
    },
    options,
  );
  let factorial = 1n;
  for (let i = 2n; i <= 200n; i++) factorial *= i;
  const prime = 2n ** 127n - 1n;
  const cube = (-123456789012345678901234567890n) ** 3n;
  assert.equal(log, `${factorial}\n${factorial / prime}\n1\n${cube}\n`);
});
