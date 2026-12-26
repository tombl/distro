// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { build, host, tree } from "../../../build/index.ts";
import { busybox, lib } from "../../index.ts";
import { go_port } from "../ports.ts";
import missing_modules from "./missing/modules.json" with { type: "json" };
import old_modules from "./old/modules.json" with { type: "json" };
import modules from "./ports/modules.json" with { type: "json" };

const program = (name: string, modules: Record<string, string>) =>
  lib.pkg(() => ({
    name,
    version: "0",
    description: "Use the ported Go modules",
    license: "MIT",
    ...lib.go(
      tree(
        Object.fromEntries(
          ["go.mod", "go.sum", "main.go"].map((file) => [
            `/${file}`,
            host(new URL(`./${name}/${file}`, import.meta.url)),
          ]),
        ),
      ),
      modules,
    ),
  }));
const ports = program("ports", modules);
const old = program("old", old_modules);
const missing = program("missing", missing_modules);

test("a Go program uses the ported modules", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), ports(), old()), options, { cpus: 2 });
  await guest.text(["ip", "link", "set", "lo", "up"]);
  const names = (await guest.text(["ports"])).trimEnd().split("\n");
  assert.ok(names.length > 10);
  for (const name of names)
    await t.test(name, async () => void (await guest.text(["ports", name])));
  await t.test("older releases", async () => void (await guest.text(["old"])));
});

test("a program that needs an MMU doesn't compile", async (t) => {
  const { options } = await fixture(t);
  await assert.rejects(build(missing().output, options), ({ message }: Error) => {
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
  const bbolt = { ...module, path: "go.etcd.io/bbolt", version: "v1.4.0" };
  assert.equal(go_port(bbolt)!.from.version, "v1.5.1");
  const gopsutil = { ...module, path: "github.com/shirou/gopsutil/v3", version: "v3.23.1" };
  assert.equal(go_port(gopsutil)!.from.version, "v3.24.5");
  const json = { ...module, path: "github.com/goccy/go-json" };
  assert.equal(go_port({ ...json, version: "v0.10.6" }), undefined);
  assert.equal(go_port({ ...json, version: "v0.11.0" })!.from.version, "v0.12.0");
  const parse = { ...module, path: "github.com/tdewolff/parse/v2" };
  assert.equal(go_port({ ...parse, version: "v2.7.16" }), undefined);
  assert.equal(go_port({ ...parse, version: "v2.7.17" })!.from.version, "v2.7.17");
});
