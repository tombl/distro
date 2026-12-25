// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { autoconf } from "../../index.ts";

test("autoconf makes a configure script that runs", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, autoconf(), options);
  await guest.fs.writeTextFile(
    "/tmp/configure.ac",
    `AC_INIT([hello], [1.2])
AC_PROG_AWK
AC_ARG_ENABLE([greeting], [AS_HELP_STRING([--enable-greeting=X], [say X])],
  [GREETING=$enableval], [GREETING=hi])
AC_SUBST([GREETING])
AS_IF([test "$GREETING" = no], [AC_MSG_ERROR([a greeting is needed])])
AC_CONFIG_FILES([greeting])
AC_OUTPUT
`,
  );
  await guest.fs.writeTextFile("/tmp/greeting.in", "@GREETING@ from @PACKAGE_STRING@\n");
  await guest.sh("autoconf");
  assert.match(await guest.text(["./configure", "--help"]), /--enable-greeting=X +say X\n/);
  await guest.sh("./configure --enable-greeting=welcome");
  assert.equal(await guest.fs.readTextFile("/tmp/greeting"), "welcome from hello 1.2\n");

  const refused = await guest.run(["./configure", "--disable-greeting"], { cwd: "/tmp" });
  assert.equal(refused.status.code, 1);
  assert.match(new TextDecoder().decode(refused.stderr), /error: a greeting is needed/);

  // The first run leaves a cache, and the second reads macros back from it.
  assert.match(
    await guest.text(["autoconf", "--trace=AC_CONFIG_FILES:$f:$l:$1"]),
    /^configure\.ac:7:greeting\n$/,
  );
  await guest.fs.writeTextFile("/tmp/configure.ac", "AC_INIT([x], [1])\nAS_IF([true], [\n");
  const broken = await guest.run(["autoconf"], { cwd: "/tmp" });
  assert.notEqual(broken.status.code, 0);
});
