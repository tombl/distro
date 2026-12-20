// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { bootLinux, type MachinePlugin } from "../src/index.ts";

test("bootLinux exposes its components and awaits each boot on the same plugin", async () => {
  let setups = 0;
  let aborted = 0;
  const counter = {
    boots: 0,
    configure({ signal }) {
      setups++;
      signal.addEventListener("abort", () => aborted++);
    },
    async booted() {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      this.boots++;
    },
  } satisfies MachinePlugin & { boots: number };
  {
    await using linux = await bootLinux({ plugins: [counter] });
    assert.equal(counter.boots, 1);
    assert.equal(linux.spawn, linux.guest.spawn);
    assert.equal(linux.run, linux.guest.run);
    assert.equal(linux.fs, linux.guest.fs);
    assert.equal(linux.exited, linux.machine.exited);
    assert.equal(linux.kill, linux.machine.kill);
    await linux.reboot();
    assert.equal(counter.boots, 2);
    assert.equal(setups, 1);
    assert.equal(aborted, 0);
    const { run } = linux;
    const result = await run(["uname", "-s"]);
    assert.ok(result.status.success);
    assert.equal(await new Response(result.stdout).text(), "Linux\n");
  }
  assert.equal(aborted, 1);
});

test("a failed boot hook releases the plugin's resources", async () => {
  const failure = new Error("plugin failed");
  let reason: unknown;
  await assert.rejects(
    bootLinux({
      plugins: [
        {
          configure({ signal }) {
            signal.addEventListener("abort", () => {
              reason = signal.reason;
            });
          },
          async booted() {
            throw failure;
          },
        },
      ],
    }),
    (error) => error === failure,
  );
  assert.equal(reason, failure);
});
