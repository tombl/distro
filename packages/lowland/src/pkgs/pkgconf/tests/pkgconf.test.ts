// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { file, merge, tree } from "../../../build/index.ts";
import { lib, pkgconf, zlib } from "../../index.ts";

const app = `prefix=/opt/app
Name: app
Description: test
Version: 2.0
Requires.private: zlib
Cflags: -I\${prefix}/include
Libs: -L\${prefix}/lib -lapp
`;

test("pkg-config finds libraries and leaves out the compiler's own paths", async (t) => {
  const { options } = await fixture(t);
  const root = merge(
    lib.install(pkgconf(), zlib()),
    tree({ "/usr/share/pkgconfig/app.pc": file(app) }),
  );
  const guest = await boot(t, root, options);
  const ask = async (...args: string[]) => (await guest.text(["pkg-config", ...args])).trim();
  assert.equal(await ask("--modversion", "zlib"), "1.3.1");
  assert.equal(await ask("--cflags", "--libs", "zlib"), "-lz");
  assert.equal(await ask("--cflags", "--libs", "app"), "-I/opt/app/include -L/opt/app/lib -lapp");
  assert.equal(await ask("--static", "--libs", "app"), "-L/opt/app/lib -lapp -lz");
  assert.equal(await ask("--variable=prefix", "app"), "/opt/app");

  const exists = async (module: string) =>
    (await guest.run(["pkg-config", "--exists", module])).status.success;
  assert.equal(await exists("app >= 2.0"), true);
  assert.equal(await exists("app > 2.0"), false);
  assert.equal(await exists("missing"), false);
});
