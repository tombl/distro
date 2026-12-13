import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

test("a bridge:port message without a port neither connects nor replaces a live port", async () => {
  const listeners = {};
  const self = {
    addEventListener(type, listener) {
      listeners[type] = listener;
    },
  };
  const worker = new URL("./public/_bridge_sw.js", import.meta.url);
  runInNewContext(readFileSync(worker, "utf8"), { self, URL, Response });

  async function connected() {
    let response;
    listeners.fetch({
      request: new Request("https://guest.example/_bridge/status"),
      respondWith(value) {
        response = value;
      },
    });
    return (await response.json()).connected;
  }

  const data = { type: "bridge:port" };
  listeners.message({ data, ports: [] });
  assert.equal(await connected(), false);

  const { port1 } = new MessageChannel();
  listeners.message({ data, ports: [port1] });
  assert.equal(await connected(), true);
  listeners.message({ data, ports: [] });
  assert.equal(await connected(), true);
});
