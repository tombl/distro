import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

test("a bridge:port message without a port neither connects nor replaces a live port", async () => {
  const listeners = new EventEmitter();
  const self = { addEventListener: listeners.on.bind(listeners) };
  const worker = new URL("./public/_bridge_sw.js", import.meta.url);
  runInNewContext(readFileSync(worker, "utf8"), { self, URL, Response });

  async function expectConnected(connected: boolean) {
    const response = Promise.withResolvers<Response>();
    assert.ok(
      listeners.emit("fetch", {
        request: new Request("https://guest.example/_bridge/status"),
        respondWith: response.resolve,
      }),
    );
    assert.deepEqual(await (await response.promise).json(), { connected });
  }

  const data = { type: "bridge:port" };
  listeners.emit("message", { data, ports: [] });
  await expectConnected(false);

  const { port1 } = new MessageChannel();
  listeners.emit("message", { data, ports: [port1] });
  await expectConnected(true);
  listeners.emit("message", { data, ports: [] });
  await expectConnected(true);
});
