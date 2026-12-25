// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { exec, file, host, merge, tree } from "../../../build/index.ts";
import { busybox, lib, quickjs } from "../../index.ts";

for (const name of ["core", "processes", "worker"]) {
  test(`quickjs ${name}`, async (t) => {
    const { options } = await fixture(t);
    const root = merge(
      // os.exec runs BusyBox's commands.
      lib.install(busybox(), quickjs()),
      tree({ [`/${name}.mjs`]: host(new URL(`./${name}.mjs`, import.meta.url)) }),
    );
    const guest = await boot(t, root, options);
    assert.equal(await guest.text(["qjs", `/${name}.mjs`]), "ok\n");
  });
}

test("qjsc compiles a script to C, which links with the engine's headers", async (t) => {
  const { options } = await fixture(t);
  const compiled = exec({
    label: "qjsc",
    root: merge(
      lib.seed,
      quickjs(),
      quickjs().dev,
      tree({ "/hello.js": file("print('hello');\n") }),
    ),
    env: lib.BUILD_ENV,
    argv: [
      "sh",
      "-ec",
      "qjsc -e -o /tmp/hello.c /hello.js && cc -c -Wall -o /tmp/hello.o /tmp/hello.c && cp /tmp/hello.c /out",
    ],
  });
  const guest = await boot(t, tree({ "/hello.c": compiled }), options);
  assert.match(await guest.fs.readTextFile("/hello.c"), /const uint8_t qjsc_hello\[/);
});
