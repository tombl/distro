import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { MessageChannel } from "node:worker_threads";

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

  // Only the live port can say that its page has gone.
  const old = new MessageChannel();
  const live = new MessageChannel();
  listeners.emit("message", { data, ports: [old.port1] });
  listeners.emit("message", { data, ports: [live.port1] });
  for (const [{ port1, port2 }, connected] of [
    [old, true],
    [live, false],
  ] as const) {
    const heard = once(port1, "message");
    port2.postMessage({ type: "closed" });
    await heard;
    await expectConnected(connected);
    port2.close();
  }
});

test("a request waits for a busy VM page, but not for one that is gone", async (t) => {
  const worker = readFileSync(new URL("./public/_bridge_sw.js", import.meta.url), "utf8");
  t.mock.timers.enable({ apis: ["setTimeout"] });

  async function request(path: string, answer: number) {
    const listeners = new EventEmitter();
    const asked = Promise.withResolvers<void>();
    const client = {
      url: "https://8080.guest.example" + path,
      postMessage: () => {
        setTimeout(() => {
          const { port1, port2 } = new MessageChannel();
          port2.on("message", (data) => {
            if (data.type !== "request") return;
            data.reply.postMessage({ type: "response", status: 200, headers: [], body: null });
            data.reply.close();
            port2.close();
          });
          port2.unref();
          listeners.emit("message", { data: { type: "bridge:port" }, ports: [port1] });
          port1.unref();
        }, answer);
        // The worker sets its own limit right after asking.
        setImmediate(asked.resolve);
      },
    };
    const self = {
      addEventListener: listeners.on.bind(listeners),
      clients: { matchAll: async () => [client] },
    };
    const fetch = async () => new Response("connecting");
    const globals = { URL, Response, Headers, MessageChannel, setTimeout, clearTimeout };
    runInNewContext(worker, { self, fetch, ...globals });
    const response = Promise.withResolvers<Response>();
    listeners.emit("fetch", {
      request: new Request("https://8080.guest.example/app.js"),
      respondWith: response.resolve,
    });
    await asked.promise;
    for (let ms = 0; ms < answer; ms += 100) {
      t.mock.timers.tick(100);
      await new Promise(setImmediate);
    }
    return (await response.promise).status;
  }

  assert.equal(await request("/_bridge/bridge.html", 900), 200);
  assert.equal(await request("/_bridge/bridge.html", 5_000), 200);
  assert.equal(await request("/_bridge/bridge.html", 16_000), 503);
  assert.equal(await request("/", 5_000), 503);
});

test("a body sent in chunks waits for its reader and stops when it leaves", async () => {
  const worker = new URL("./public/_bridge_sw.js", import.meta.url);
  const chunks = runInNewContext(readFileSync(worker, "utf8") + "\nchunks", {
    self: { addEventListener() {} },
    ReadableStream,
    TypeError,
  });
  const { port1, port2 } = new MessageChannel();
  const asked: string[] = [];
  port2.onmessage = ({ data }) => {
    asked.push(data.type);
    if (data.type === "pull")
      port2.postMessage({ type: "chunk", chunk: new Uint8Array([asked.length]) });
  };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
  const reader = chunks(port1).getReader();
  await settle();
  assert.deepEqual(asked, ["pull"]);
  assert.deepEqual([...(await reader.read()).value], [1]);
  await settle();
  assert.deepEqual(asked, ["pull", "pull"]);
  await reader.cancel();
  await settle();
  assert.deepEqual(asked, ["pull", "pull", "cancel"]);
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
