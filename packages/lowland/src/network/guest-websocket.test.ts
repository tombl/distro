// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { guest_test, type TestGuest } from "../../test/guest.ts";
import { connect_with_retry } from "../../test/helpers.ts";
import { guestFetchHandler } from "./fetch-to-http.ts";
import type { GuestWebSocketEvent } from "./guest-websocket.ts";

// tcpsvd hands each connection to this script, which accepts the upgrade and
// then runs `$1` with the frames to send.
const upgrade = String.raw`
cr=$(printf '\r')
while read -r name value; do
  [ "$name" = "$cr" ] && break
  if [ "$name" = Sec-WebSocket-Key: ]; then key=$(printf %s "$value" | tr -d '\r'); fi
done
accept=$(printf %s258EAFA5-E914-47DA-95CA-C5AB0DC85B11 "$key" | sha1sum | cut -d' ' -f1 | xxd -r -p | base64)
printf 'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: %s\r\n\r\n' "$accept"
`;

function serve(guest: TestGuest, port: number, script: string) {
  return guest.exec(["tcpsvd", "0.0.0.0", String(port), "sh", "-c", upgrade + script]);
}

/** Connects, and collects what happens until the socket closes or fails. */
async function events_of(guest: TestGuest, port: number) {
  const events: (GuestWebSocketEvent | "open")[] = [];
  await connect_with_retry(async () => (await guest.network.connect({ port })).close());
  const socket = guestFetchHandler(guest.network, { port }).webSocket(new URL("ws://a.test/"), {
    origin: "http://a.test",
    signal: AbortSignal.timeout(20_000),
  });
  let failure: unknown;
  try {
    for await (const event of socket) events.push(event.type === "open" ? "open" : event);
  } catch (error) {
    failure = error;
  }
  return { events, failure };
}

guest_test("guest-websocket", async (t, fixture) => {
  const guest = await fixture.spawn();

  await t.test("a socket opens, delivers a message and answers the server's close", async () => {
    await serve(
      guest,
      8081,
      String.raw`printf '\201\002hi\210\002\003\350'; head -c 8 > /tmp/part && mv /tmp/part /tmp/reply`,
    );
    const { events, failure } = await events_of(guest, 8081);
    assert.equal(failure, undefined);
    assert.deepEqual(events, [
      "open",
      { type: "message", data: "hi" },
      { type: "close", code: 1000, reason: "" },
    ]);
    const reply = await connect_with_retry(() => guest.fs.readFile("/tmp/reply"));
    // A client masks its frames: two bytes of header, a mask, and the code.
    assert.deepEqual([reply[0], reply[1], reply.length], [0x88, 0x82, 8]);
    assert.deepEqual([reply[6]! ^ reply[2]!, reply[7]! ^ reply[3]!], [3, 232]);
  });

  await t.test(
    "a server that leaves right after its close frame still yields its close",
    async () => {
      await serve(guest, 8082, String.raw`printf '\210\002\003\350'`);
      const { events, failure } = await events_of(guest, 8082);
      assert.equal(failure, undefined);
      assert.deepEqual(events, ["open", { type: "close", code: 1000, reason: "" }]);
    },
  );

  await t.test("a frame that breaks the protocol fails the socket", async () => {
    // A server must not mask its frames.
    await serve(guest, 8083, String.raw`printf '\201\201\000\000\000\000h'; cat > /dev/null`);
    const { events, failure } = await events_of(guest, 8083);
    assert.match(String(failure), /WebSocket protocol error/);
    assert.deepEqual(events, ["open"]);
  });
});
