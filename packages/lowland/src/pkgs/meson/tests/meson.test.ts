// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { tree } from "../../../build/index.ts";
import { busybox, clang, lib, meson, zlib } from "../../index.ts";

const fribidi = lib.source({
  url: "https://github.com/fribidi/fribidi/releases/download/v1.0.18/fribidi-1.0.18.tar.xz",
  integrity: "sha256-HeXoBz0DU4i3HQstRSsdofjK7qincCmXtAH+G2JQcn8=",
});

test("meson configures, builds, tests and installs a project", async (t) => {
  const { options } = await fixture(t);
  const root = tree({
    "/": lib.install(busybox(), clang(), meson(), zlib()),
    "/src/fribidi": fribidi,
  });
  const guest = await boot(t, root, options, { cpus: 4 });
  assert.equal(await guest.text(["meson", "--version"]), `${meson().version}\n`);

  await t.test("FriBidi", async () => {
    const log = await guest.sh(`
      meson setup build /src/fribidi --prefix=/tmp/installed
      meson compile -C build
      meson test -C build
      meson install -C build
    `);
    assert.match(log, /Ok: +[1-9]\d*/);
    assert.match(log, /Fail: +0/);
    // Hebrew is stored in reading order and shown from the right. The number
    // in it still reads from the left.
    await guest.fs.writeTextFile("/tmp/text", "abc אבג 123\n");
    assert.equal(await guest.sh("installed/bin/fribidi --nopad --ltr text"), "abc 123 גבא\n");
  });

  await t.test("a C++ project that needs a library", async () => {
    await guest.fs.mkdir("/tmp/app");
    await guest.fs.writeTextFile(
      "/tmp/app/meson.build",
      `project('app', 'cpp', default_options: ['cpp_std=c++20', 'buildtype=release'])
executable('app', 'main.cc', dependencies: [dependency('zlib'), dependency('threads')])
`,
    );
    await guest.fs.writeTextFile(
      "/tmp/app/main.cc",
      `#include <iostream>
#include <zlib.h>
int main() { std::cout << crc32(0, reinterpret_cast<const Bytef *>("123456789"), 9) << "\\n"; }
`,
    );
    const log = await guest.sh("cd app; meson setup build; ninja -C build");
    assert.match(log, /Run-time dependency zlib found: YES/);
    // CRC-32's published check value, 0xcbf43926.
    assert.equal(await guest.text(["/tmp/app/build/app"]), "3421780262\n");
  });
});
