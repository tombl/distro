import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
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

  const { port1, port2 } = new MessageChannel();
  const bound = once(port2, "message");
  listeners.emit("message", { data, ports: [port1] });
  assert.deepEqual(await bound, [{ type: "bound" }]);
  port2.close();
  await expectConnected(true);
  listeners.emit("message", { data, ports: [] });
  await expectConnected(true);
});

test("HTML injection preserves a split doctype and the remaining bytes", async () => {
  const worker = new URL("./public/_bridge_sw.js", import.meta.url);
  const inject = runInNewContext(readFileSync(worker, "utf8") + "\ninject", {
    self: { addEventListener() {} },
    TextEncoder,
    TextDecoder,
    TransformStream,
  });
  const encoder = new TextEncoder();
  const chunks = ["<!doc", "type html><script>start()</script>", "🌱"];
  const body = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  assert.equal(
    await new Response(inject(body)).text(),
    '<!doctype html><script src="/_bridge/websocket.js"></script><script>start()</script>🌱',
  );
});
