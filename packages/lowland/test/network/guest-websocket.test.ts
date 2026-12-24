// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { fetchToHttp } from "../../src/network/fetch-to-http.ts";
import type { TcpConnection } from "../../src/network/types.ts";

const ADDRESS = { transport: "tcp", hostname: "192.0.2.1", port: 80 } as const;
const CLOSE_1000 = [0x88, 2, 3, 232];

/**
 * Runs a client against a server that upgrades it and sends `frames` at once.
 * With `leaves`, the server closes its socket without waiting for a reply.
 */
async function run(frames: number[], { leaves = false } = {}) {
  let incoming!: ReadableStreamDefaultController<Uint8Array>;
  const replies: Uint8Array[] = [];
  let upgraded = false;
  const connection: TcpConnection = {
    readable: new ReadableStream({ start: (controller) => void (incoming = controller) }),
    writable: new WritableStream({
      write(chunk) {
        if (upgraded) {
          if (leaves) throw new Error("peer reset TCP connection");
          replies.push(chunk);
          return;
        }
        upgraded = true;
        const key = /\r\nSec-WebSocket-Key: (.+)\r\n/.exec(new TextDecoder().decode(chunk))![1]!;
        const accept = createHash("sha1")
          .update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
          .digest("base64");
        const head =
          "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
          `Sec-WebSocket-Accept: ${accept}\r\n\r\n`;
        incoming.enqueue(Uint8Array.from([...new TextEncoder().encode(head), ...frames]));
      },
    }),
    localAddr: ADDRESS,
    remoteAddr: ADDRESS,
    close() {},
  };
  const events: unknown[] = [];
  const socket = fetchToHttp(async () => connection).webSocket(new URL("ws://a.test/"), {
    origin: "http://a.test",
    signal: new AbortController().signal,
  });
  const failure = await (async () => {
    for await (const event of socket) events.push(event.type === "open" ? "open" : event);
  })().catch((error: unknown) => error);
  return { events, failure, replies };
}

test("a socket opens, delivers a message and answers the server's close", async () => {
  const { events, failure, replies } = await run([0x81, 2, 104, 105, ...CLOSE_1000]);
  assert.equal(failure, undefined);
  assert.deepEqual(events, [
    "open",
    { type: "message", data: "hi" },
    { type: "close", code: 1000, reason: "" },
  ]);
  assert.deepEqual(
    replies.map((reply) => reply[0]),
    [0x88],
  );
});

test("a server that leaves right after its close frame still yields its close", async () => {
  const { events, failure } = await run(CLOSE_1000, { leaves: true });
  assert.equal(failure, undefined);
  assert.deepEqual(events, ["open", { type: "close", code: 1000, reason: "" }]);
});

test("a frame that breaks the protocol fails the socket", async () => {
  // A server must not mask its frames.
  const { events, failure } = await run([0x81, 0x81, 0, 0, 0, 0, 104]);
  assert.match(String(failure), /WebSocket protocol error/);
  assert.deepEqual(events, ["open"]);
});
