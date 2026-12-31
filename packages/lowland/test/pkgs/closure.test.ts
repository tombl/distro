// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import type { Executor } from "../../src/build/build.ts";
import { build, file, memoryStore, tree } from "../../src/build/index.ts";
import { pkg } from "../../src/pkgs/lib/index.ts";

test("runtime-only changes reach the final tree without rerunning dependent commands", async () => {
  const store = memoryStore();
  const ran: string[] = [];
  const executor: Executor = {
    identity: "fixture/1",
    async run({ argv }) {
      const command = argv.at(-1)!.split("\n")[1]!;
      ran.push(command);
      const path = command.startsWith("data-") ? "/share/data" : `/usr/bin/${command}`;
      return (await build(tree({ [`/out${path}`]: file(command) }), { store })).built;
    },
  };

  const base = { version: "1", src: tree({}), root: tree({}) };
  const app = (revision: string) => {
    const data = pkg(() => ({ ...base, name: "data", build: `data-${revision}` }));
    const tool = pkg(() => ({ ...base, name: "tool", build: "tool", runtimeDeps: [data()] }));
    return pkg(() => ({ ...base, name: "app", build: "app", runtimeDeps: [tool()] }))();
  };
  const first = await build(app("a"), { store, executor });
  assert.deepEqual(ran.sort(), ["app", "data-a", "tool"]);
  assert.equal(await (await first.read("/share/data")).text(), "data-a");

  ran.length = 0;
  const updated = app("b");
  const second = await build(updated, { store, executor });
  assert.deepEqual(ran, ["data-b"]);
  assert.notEqual(second.hash, first.hash);
  assert.equal(await (await second.read("/share/data")).text(), "data-b");

  const alone = await build(updated.output, { store, executor });
  assert.equal(await (await alone.read("/usr/bin/app")).text(), "app");
  await assert.rejects(alone.read("/share/data"), /no such file/);
  await assert.rejects(alone.read("/usr/bin/tool"), /no such file/);
});
