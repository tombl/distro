import assert from "node:assert/strict";
import test from "node:test";
import { spawner } from "../../src/machine/spawn.ts";
import type { WorkerMessage } from "../../src/machine/worker.ts";
import { bootMachine } from "../../src/machine/index.ts";
import { guestAgent } from "../../src/guest/index.ts";
import { collect } from "./helpers.ts";
import { mountRoot, rootDevice } from "./system.ts";

// Firefox can queue a new worker until another process exits. Delay the
// worker's first message so it cannot run guest code. On one CPU, cat can
// only exit if the task waiting for the new worker gave up that CPU.
for (const [operation, command, program] of [
  ["fork", "(echo done); :", "sh"],
  ["exec", "exec /bin/echo done", "echo"],
] as const) {
  test(
    `${operation} releases the CPU while its worker is queued`,
    { timeout: 30_000 },
    async (t) => {
      // Delay the shell's worker only. The session can open new syscall
      // lanes even after both commands start. Parking a lane worker here
      // could prevent the peer from receiving EOF in the first place.
      let armed = false;
      const queued = Promise.withResolvers<() => void>();
      const spawn = spawner.spawn_worker;
      t.mock.method(spawner, "spawn_worker", ((name, handlers) =>
        spawn(name, {
          ...handlers,
          on_message(raw) {
            const message = raw as WorkerMessage;
            if (
              armed &&
              message.type === "spawn_worker" &&
              message.name.startsWith(`${program} (`)
            ) {
              armed = false;
              queued.resolve(() => handlers.on_message(message));
            } else handlers.on_message(message);
          },
        })) satisfies typeof spawn);
      const agent = guestAgent();
      await using machine = await bootMachine({ cpus: 1, devices: [rootDevice(), agent] });
      const guest = await agent.init(machine);
      await mountRoot(guest);

      // Both commands must already be blocked on input before arming.
      const ready = new TextEncoder().encode(".");
      const line = new TextEncoder().encode("\n");
      const peer = await guest.spawn(["cat"]);
      const input = peer.stdin.getWriter();
      await input.write(ready);
      assert.deepEqual((await peer.stdout.getReader().read()).value, ready);
      const child = await guest.spawn([
        "sh",
        "-c",
        `read -r init; printf . >&2; read -r go; ${command}`,
      ]);
      const writer = child.stdin.getWriter();
      await writer.write(line);
      const reader = child.stderr.getReader();
      assert.deepEqual((await reader.read()).value, ready);

      armed = true;
      await writer.write(line);
      const start = await Promise.race([queued.promise, child.status]);
      assert.ok(typeof start === "function", "no worker was queued");
      try {
        await input.close();
        assert.deepEqual(await peer.status, { success: true, code: 0, signal: null });
      } finally {
        start();
      }

      assert.deepEqual(await child.status, { success: true, code: 0, signal: null });
      assert.ok((await reader.read()).done);
      assert.equal(new TextDecoder().decode(await collect(child.stdout)), "done\n");
    },
  );
}
