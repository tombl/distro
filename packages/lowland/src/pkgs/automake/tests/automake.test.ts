// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { automake, lib, make } from "../../index.ts";

test("automake makes a project that installs and packs itself", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(automake(), make()), options);
  const write = (name: string, text: string) => guest.fs.writeTextFile(`/tmp/${name}`, text);
  await write(
    "configure.ac",
    `AC_INIT([hello], [1.2])
AM_INIT_AUTOMAKE([foreign])
AC_CONFIG_FILES([Makefile])
AC_OUTPUT
`,
  );
  await write(
    "Makefile.am",
    `bin_SCRIPTS = hello
EXTRA_DIST = hello.in check.sh
CLEANFILES = hello
TESTS = check.sh
hello: hello.in Makefile
	sed 's/%V%/$(VERSION)/' $(srcdir)/hello.in > $@
	chmod +x $@
`,
  );
  await write("hello.in", "#!/bin/sh\necho hello %V%\n");
  await write("check.sh", "#!/bin/sh\ntest \"$(./hello)\" = 'hello 1.2'\n");
  await guest.sh("chmod +x check.sh; aclocal; automake --add-missing; autoconf; ./configure");
  assert.match(await guest.text(["make", "check"]), /# PASS: +1\n/);
  await guest.sh("make DESTDIR=/tmp/root install");
  assert.equal(await guest.text(["/tmp/root/usr/local/bin/hello"]), "hello 1.2\n");
  // Unpacks the archive elsewhere, and builds, checks, installs and removes it there.
  assert.match(await guest.sh("make distcheck 2>&1"), /hello-1\.2 archives ready for distribution/);
});
