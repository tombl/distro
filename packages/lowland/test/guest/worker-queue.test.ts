import assert from "node:assert/strict";
import test from "node:test";
import { Worker } from "node:worker_threads";
import { bootMachine } from "../../src/machine/index.ts";
import { guestAgent } from "../../src/guest/index.ts";
import { root_mount } from "./assets.ts";
import { collect } from "./helpers.ts";

// Firefox can queue a new worker until another process exits. Delay the
// worker's first message so it cannot run guest code. On one CPU, cat can
// only exit if the task waiting for the new worker gave up that CPU.
for (const [operation, command] of [
  ["fork", "(echo done); :"],
  ["exec", "exec /bin/echo done"],
] as const) {
  test(
    `${operation} releases the CPU while its worker is queued`,
    { timeout: 30_000 },
    async (t) => {
      const agent = guestAgent({ mounts: [root_mount()] });
      const machine = await bootMachine({ cpus: 1, plugins: [agent] });
      t.after(async () => {
        machine.close();
        await machine.closed;
      });

      // Open both sessions before intercepting a worker. The guest agent
      // can itself start workers when a pipe is used for the first time.
      const ready = new TextEncoder().encode(".");
      const line = new TextEncoder().encode("\n");
      const peer = await agent.spawn(["cat"]);
      const input = peer.stdin.getWriter();
      await input.write(ready);
      assert.deepEqual((await peer.stdout.getReader().read()).value, ready);
      const child = await agent.spawn([
        "sh",
        "-c",
        `read -r init; printf . >&2; read -r go; ${command}`,
      ]);
      const writer = child.stdin.getWriter();
      await writer.write(line);
      const reader = child.stderr.getReader();
      assert.deepEqual((await reader.read()).value, ready);

      const queued = Promise.withResolvers<() => void>();
      const send = Worker.prototype.postMessage;
      t.mock.method(
        Worker.prototype,
        "postMessage",
        function (this: Worker, ...args: Parameters<typeof send>) {
          queued.resolve(() => send.apply(this, args));
        },
        { times: 1 },
      );

      await writer.write(line);
      const start = await Promise.race([queued.promise, child.status]);
      assert.ok(typeof start === "function", "no worker was queued");
      await input.close();
      assert.deepEqual(await peer.status, { success: true, code: 0, signal: null });
      start();

      assert.deepEqual(await child.status, { success: true, code: 0, signal: null });
      assert.ok((await reader.read()).done);
      assert.equal(new TextDecoder().decode(await collect(child.stdout)), "done\n");
    },
  );
}
