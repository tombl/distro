import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { displayHost } from "./host.ts";

// Exercise the host without a DOM, guest image, HTTP bridge or terminal.
async function fixture(t, acquire) {
  let accept, stopped = false;
  const errors = [];
  const host = displayHost({
    listen(port, handler) {
      accept = handler;
      return { port, close() { stopped = true; } };
    },
  }, { acquire, onError: error => errors.push(error) });
  const { port1, port2 } = new MessageChannel();
  t.after(() => { port1.close(); port2.close(); });
  host.listen(port2);
  const [ready] = await once(port1, "message");
  assert.equal(ready.address, "vsock:2:7000");
  return {
    errors,
    offer: () => once(port1, "message").then(([offer]) => offer),
    async stop() {
      port1.postMessage(null);
      const [message] = await once(port1, "message");
      assert.equal(message.ended, true);
      assert.equal(stopped, true);
    },
    connect(...chunks) {
      const eof = Promise.withResolvers();
      const close = () => eof.resolve(new Uint8Array());
      const done = accept({
        async read() { return chunks.length ? new TextEncoder().encode(chunks.shift()) : eof.promise; },
        close,
      });
      return { done, close };
    },
  };
}

test("a split URL and one connection survive listener shutdown", async t => {
  let released = 0;
  const f = await fixture(t, port => {
    assert.equal(port, 31337);
    return { origin: "https://example.org", release: () => released++ };
  });
  const client = f.connect("http://local", "host:31337/path?q=x#part\n");
  const { src, connection } = await f.offer();
  t.after(() => connection.close());
  assert.equal(src, "https://example.org/path?q=x#part");
  await f.stop();
  assert.equal(released, 0);
  connection.postMessage(null);
  await client.done;
  assert.equal(released, 1);
  assert.deepEqual(f.errors, []);
});

test("guest EOF closes a view, and pending origin acquisition cannot resurrect it", async t => {
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  let released = 0;
  const f = await fixture(t, async port => {
    if (port === 81) { started.resolve(); await gate.promise; }
    return { origin: "https://example.org", release: () => released++ };
  });
  const client = f.connect("http://localhost/\n");
  const { connection } = await f.offer();
  t.after(() => connection.close());
  client.close();
  await once(connection, "message");
  await client.done;
  const pending = f.connect("http://localhost:81/\n");
  await started.promise;
  pending.close();
  await new Promise(resolve => setImmediate(resolve));
  gate.resolve();
  await pending.done;
  await f.stop(); // The next message must be the listener shutdown.
  assert.equal(released, 2);
  assert.deepEqual(f.errors, []);
});

test("invalid requests never reach the HTTP adapter", async t => {
  let calls = 0;
  const f = await fixture(t, () => { calls++; });
  for (const line of ["http://elsewhere/", "http://localhost:0/", "file:///etc/passwd",
    "http://localhost/" + "x".repeat(8192), "http://localhost/\nsecond"]) {
    await f.connect(line + "\n").done;
  }
  await f.stop();
  assert.equal(calls, 0);
  assert.equal(f.errors.length, 5);
});
