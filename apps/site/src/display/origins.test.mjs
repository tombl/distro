import { test } from "node:test";
import assert from "node:assert/strict";
import { guestOrigins } from "./origins.ts";

// Stand in for the bridge's hidden frames, which connect as soon as they load.
function frames(t) {
  const open = new Set();
  const page = new EventTarget();
  globalThis.window = page;
  globalThis.document = {
    createElement() {
      const element = {
        contentWindow: {
          postMessage(message, origin, [port]) {
            port.postMessage({ type: "bound" });
            port.unref();
          },
        },
        remove: () => open.delete(element.src),
      };
      return element;
    },
    body: {
      appendChild(element) {
        open.add(element.src);
        const event = Object.assign(new Event("message"), {
          source: element.contentWindow,
          origin: new URL(element.src).origin,
          data: { type: "bridge:ready" },
        });
        queueMicrotask(() => page.dispatchEvent(event));
      },
    },
  };
  t.after(() => {
    delete globalThis.window;
    delete globalThis.document;
  });
  return () => [...open].map((src) => Number(new URL(src).host.split(".")[0]));
}

test("a server's port stays connected for tabs after its window closes", async (t) => {
  const connected = frames(t);
  const origins = guestOrigins(() => async () => new Response());
  const server = await origins.acquire(3000);
  const app = await origins.acquire(40000);
  assert.deepEqual(connected(), [3000, 40000]);
  server.release();
  app.release();
  assert.deepEqual(connected(), [3000]);
  (await origins.acquire(3000)).release();
  assert.deepEqual(connected(), [3000]);
  origins.close();
  assert.deepEqual(connected(), []);
});
