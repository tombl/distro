import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { MessageChannel, type MessagePort, Worker } from "node:worker_threads";
import { bootMachine } from "@lowland/kernel";
import { guestAgent } from "../src/index.ts";
import { root_device, spawn_exit } from "./assets.ts";

/**
 * Relays every worker-spawned worker's InitMessage through this thread the
 * way Firefox delivers it: a message still in flight when the spawning worker
 * closes its end of the port is lost. Holding each message for `hold_ms`
 * widens that window. With `drop_all`, every message is lost instead. Also
 * tracks every live worker the machine started.
 */
function relay_setups(t: TestContext, hold_ms: number) {
  const live = new Set<Worker>();
  const relay = { live, dropped: 0, drop_all: false };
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
      const channel = new MessageChannel();
      let closed = false;
      port.once("close", () => (closed = true));
      port.once("message", (init) => {
        setTimeout(() => {
          if (closed || relay.drop_all) relay.dropped++;
          else channel.port2.postMessage(init);
          port.close();
        }, hold_ms);
      });
      send.call(this, { type: "forwarded_init", port: channel.port1 }, [channel.port1]);
    },
  );
  return relay;
}

async function read_all(stream: ReadableStream<Uint8Array>) {
  let text = "";
  const decoder = new TextDecoder();
  for await (const chunk of stream) text += decoder.decode(chunk, { stream: true });
  return text + decoder.decode();
}

test(
  "a thread's spawned thread runs though the thread exits at once",
  { timeout: 120_000 },
  async (t) => {
    const relay = relay_setups(t, 50);
    const agent = guestAgent();
    const machine = await bootMachine({ cpus: 2, plugins: [root_device(), agent] });
    t.after(async () => {
      machine.close();
      await machine.closed;
    });
    await agent.fs.writeFile("/tmp/spawn-exit", spawn_exit);
    await agent.fs.chmod("/tmp/spawn-exit", 0o755);

    const finished = (async () => {
      const child = await agent.exec(["/tmp/spawn-exit"]);
      await child.stdin.close();
      return Promise.all([read_all(child.stdout), child.status]);
    })();
    const timeout = new Promise<never>((_, reject) =>
      setTimeout(
        () => reject(new Error(`still running; ${relay.dropped} setups were lost`)),
        60_000,
      ).unref(),
    );
    const [stdout, status] = await Promise.race([finished, timeout]);
    assert.equal(stdout, "ok\n");
    assert.deepEqual(status, { success: true, code: 0, signal: null });
    assert.equal(relay.dropped, 0);
  },
);

test(
  "closing the machine ends a worker waiting for a thread that never runs",
  { timeout: 60_000 },
  async (t) => {
    const relay = relay_setups(t, 0);
    const agent = guestAgent();
    const machine = await bootMachine({ cpus: 2, plugins: [root_device(), agent] });
    await agent.fs.writeFile("/tmp/spawn-exit", spawn_exit);
    await agent.fs.chmod("/tmp/spawn-exit", 0o755);

    // Every outer thread now waits, as it exits, for an inner thread whose
    // worker never receives its setup.
    relay.drop_all = true;
    void agent.exec(["/tmp/spawn-exit"]).catch(() => {});
    const deadline = Date.now() + 10_000;
    while (relay.dropped === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.ok(relay.dropped > 0, "no setup was lost");

    machine.close();
    await machine.closed;
    // Well within the time a waiting worker gives up on its own.
    const until = Date.now() + 5_000;
    while (relay.live.size > 0 && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(relay.live.size, 0, `${relay.live.size} workers outlived the machine`);
  },
);
