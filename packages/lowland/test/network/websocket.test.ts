// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { WebSocketClient } from "../../src/network/websocket.ts";

const url = new URL("ws://example.test:8080/echo");
const origin = "http://example.test:8080";

function upgrade(client: WebSocketClient) {
  const request = new TextDecoder().decode(client.request);
  const key = /^Sec-WebSocket-Key: (.+)$/m.exec(request)![1]!;
  const accept = createHash("sha1")
    .update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
    .digest("base64");
  return new TextEncoder().encode(
    "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
      "Sec-WebSocket-Accept: " +
      accept +
      "\r\n\r\n",
  );
}

test("a ping pauses a fragmented UTF-8 message even when TCP coalesces the upgrade", async () => {
  const client = await WebSocketClient.create(url, origin);
  const packet = Uint8Array.from([...upgrade(client), 1, 1, 0xe2, 137, 1, 42, 128, 2, 0x82, 0xac]);
  const events = client.receive(packet);
  assert.deepEqual(events.next().value, { type: "open", protocol: "" });
  const pong = events.next().value;
  assert.ok(pong && pong.type === "write");
  assert.equal(pong.bytes[0], 138);
  assert.equal(pong.bytes[1], 129);
  assert.equal(pong.bytes[2]! ^ pong.bytes[6]!, 42);
  assert.deepEqual(events.next().value, { type: "message", data: "€" });
  assert.ok(events.next().done);
});

test("single-byte reads enforce the message limit across frames", async () => {
  const client = await WebSocketClient.create(url, origin, [], 3);
  const events = [...upgrade(client), 2, 2, 42, 43, 128, 2].flatMap((byte) => [
    ...client.receive(Uint8Array.of(byte)),
  ]);
  assert.deepEqual(
    events.map((event) => event.type),
    ["open", "write", "close"],
  );
  const close = events[1]!;
  assert.ok(close.type === "write");
  assert.equal(close.bytes[0], 136);
  const [, , a, b, , , hi, lo] = close.bytes;
  assert.equal(((a! ^ hi!) << 8) | (b! ^ lo!), 1009);
  assert.equal(client.end(), undefined);
});

test("closing between messages takes effect within the same TCP read", async () => {
  const client = await WebSocketClient.create(url, origin);
  const packet = Uint8Array.from([...upgrade(client), 129, 1, 65, 129, 1, 66, 136, 2, 3, 232]);
  const events = client.receive(packet);
  assert.deepEqual(events.next().value, { type: "open", protocol: "" });
  assert.deepEqual(events.next().value, { type: "message", data: "A" });
  client.close();
  assert.deepEqual([...events], [{ type: "close", code: 1000, reason: "", failed: false }]);
});
