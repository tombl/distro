import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { MessageChannel, type MessagePort, Worker } from "node:worker_threads";
import { bootMachine } from "@lowland/kernel";
import { guestAgent } from "../src/index.ts";
import { root_device } from "./assets.ts";

type SetupCounter = Int32Array<SharedArrayBuffer>;

/**
 * Relays every worker-spawned worker's InitMessage through this thread, so a
 * test can see each spawning worker's count of workers yet to receive their
 * setup and can lose the new worker's report to it. Also tracks every live
 * worker the machine started.
 */
function relay_setups(t: TestContext, { lose_reports }: { lose_reports: boolean }) {
  const live = new Set<Worker>();
  const counters: SetupCounter[] = [];
  const send = Worker.prototype.postMessage;
  t.mock.method(
    Worker.prototype,
    "postMessage",
    function (this: Worker, ...[message, transfer]: Parameters<typeof send>) {
      if (!live.has(this)) {
        live.add(this);
        this.once("exit", () => live.delete(this));
      }
      const forwarded = message as { type?: string; port?: MessagePort };
      if (forwarded.type !== "forwarded_init" || !forwarded.port) {
        return send.call(this, message, transfer);
      }
      const { port } = forwarded;
      const relay = new MessageChannel();
      const on_init = (init: { setup: SetupCounter }) => {
        port.off("message", on_init);
        port.close();
        counters.push(init.setup);
        if (lose_reports) init.setup = new Int32Array(new SharedArrayBuffer(4));
        relay.port2.postMessage(init);
      };
      port.on("message", on_init);
      send.call(this, { type: "forwarded_init", port: relay.port1 }, [relay.port1]);
    },
  );
  return { live, counters };
}

async function until(condition: () => boolean, timeout_ms: number) {
  const deadline = Date.now() + timeout_ms;
  while (!condition() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return condition();
}

test(
  "a long-lived spawning worker holds no state per spawned worker",
  { timeout: 120_000 },
  async (t) => {
    const { counters } = relay_setups(t, { lose_reports: false });
    const agent = guestAgent();
    const machine = await bootMachine({ cpus: 2, plugins: [root_device(), agent] });
    t.after(async () => {
      machine.close();
      await machine.closed;
    });

    // The shell stays in the kernel, reading, after its loop: its event loop
    // never turns, yet nothing it spawned may still count against it.
    const shell = await agent.exec([
      "sh",
      "-c",
      "i=0; while [ $i -lt 100 ]; do /bin/true; i=$((i + 1)); done; echo done; read -r _ || true",
    ]);
    const output = shell.stdout.getReader();
    assert.equal(new TextDecoder().decode((await output.read()).value), "done\n");

    assert.ok(counters.length >= 100, `only ${counters.length} workers were spawned`);
    const pending = counters.filter((counter) => Atomics.load(counter, 0) !== 0);
    assert.equal(pending.length, 0, `${pending.length} spawning workers have setups pending`);

    await shell.stdin.close();
    assert.deepEqual(await shell.status, { success: true, code: 0, signal: null });
    assert.ok((await output.read()).done);
  },
);

test(
  "closing the machine ends workers waiting on setups never reported",
  { timeout: 60_000 },
  async (t) => {
    const { live, counters } = relay_setups(t, { lose_reports: true });
    const agent = guestAgent();
    const machine = await bootMachine({ cpus: 2, plugins: [root_device(), agent] });

    // Every fork child that execs now waits, after its exec, for a report
    // from its successor that never comes.
    for (let run = 0; run < 3; run++) {
      const child = await agent.exec(["sh", "-c", "/bin/true; /bin/true"]);
      await child.stdin.close();
      assert.deepEqual(await child.status, { success: true, code: 0, signal: null });
    }
    assert.ok(
      counters.some((counter) => Atomics.load(counter, 0) > 0),
      "no worker is waiting on a lost report",
    );

    machine.close();
    await machine.closed;
    // Well within the time a waiting worker gives up on its own.
    assert.ok(
      await until(() => live.size === 0, 5_000),
      `${live.size} workers outlived the machine`,
    );
  },
);
