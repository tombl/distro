// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { build, host, tree } from "../../../build/index.ts";
import { lib } from "../../index.ts";
import { go_port } from "../ports.ts";
import modules from "./modules.json" with { type: "json" };

const program = (name: string) =>
  lib.pkg(() => ({
    name,
    version: "0",
    description: "Exercise the Go syscall port",
    license: "MIT",
    ...lib.go(
      tree({
        "/go.mod": host(new URL("./go.mod", import.meta.url)),
        "/go.sum": host(new URL("./go.sum", import.meta.url)),
        "/main.go": host(new URL(`./${name}/main.go`, import.meta.url)),
      }),
      modules,
    ),
  }))();

test("Go starts a session, handles signals and reads 64-bit file metadata", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, program("port"), options, { cpus: 2 });
  await guest.text(["porttest"]);
});

test("a program that needs an MMU doesn't compile", async (t) => {
  const { options } = await fixture(t);
  await assert.rejects(build(program("missing").output, options), ({ message }: Error) => {
    const names = [...message.matchAll(/undefined: (\w+\.\w+)/g)].map(([, name]) => name);
    assert.deepEqual(names, [
      "syscall.Mmap",
      "unix.Mmap",
      "unix.Madvise",
      "unix.Mprotect",
      "unix.Msync",
      "unix.Mlock",
      "unix.Munlock",
      "unix.Mlockall",
      "unix.Munlockall",
    ]);
    return true;
  });
});

test("a program can use an older module than the ported one, but no newer one", () => {
  const module = { path: "golang.org/x/sys", integrity: "" };
  const port = go_port({ ...module, version: "v0.9.0" });
  assert.match(port!.from.version, /^v0\.\d\d\.0$/);
  assert.throws(() => go_port({ ...module, version: "v0.999.0" }), /this program needs v0\.999\.0/);
  assert.equal(go_port({ ...module, path: "golang.org/x/text", version: "v0.1.0" }), undefined);
});
