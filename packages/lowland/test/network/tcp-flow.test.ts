// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { test } from "node:test";
import { TcpFlow, type TcpOutgoingSegment } from "../../src/network/tcp-flow.ts";

function host_flow(send: (segment: TcpOutgoingSegment) => Promise<void>) {
  let closed = 0;
  const flow = new TcpFlow({
    key: "test",
    localAddr: { transport: "tcp", hostname: "192.0.2.1", port: 2000 },
    remoteAddr: { transport: "tcp", hostname: "192.0.2.2", port: 3000 },
    initialSendSequence: 100,
    initialReceiveSequence: 0,
    peerWindow: 0,
    activeOpen: true,
    send,
    onClose: () => closed++,
  });
  return {
    flow,
    get closed() {
      return closed;
    },
  };
}

test("one TCP flow serializes data and FIN, copying caller-owned bytes", async () => {
  const sent: TcpOutgoingSegment[] = [];
  const { flow } = host_flow(async (segment) => {
    sent.push(segment);
  });
  const connected = flow.startConnect("handshake timed out");
  assert.equal(sent.length, 1);
  flow.onPacket({
    sequence: 500,
    acknowledgement: 101,
    flags: 0x12,
    window: 65535,
    payload: new Uint8Array(),
  });
  await connected;

  const bytes = Uint8Array.from({ length: 2500 }, (_, index) => index % 251);
  const expected = bytes.slice();
  const written = flow.write(bytes);
  const ended = flow.end();
  bytes.fill(0);
  const data = sent.filter((segment) => segment.payload.byteLength > 0);
  assert.equal(data.length, 2);
  for (const ack of [1301, 2501]) {
    flow.onPacket(segment(501, ack, ACK));
    assert.ok(!sent.some((packet) => packet.flags & FIN));
  }
  flow.onPacket(segment(501, 2601, ACK));
  await written;
  assert.deepEqual(
    data.map((segment) => segment.sequence),
    [101, 1561],
  );
  assert.deepEqual(
    data.map((segment) => segment.payload.byteLength),
    [1460, 1040],
  );
  assert.deepEqual(Uint8Array.from(data.flatMap((segment) => [...segment.payload])), expected);
  const fin = sent.filter((segment) => segment.flags & 0x01);
  assert.equal(fin.length, 1);
  assert.equal(fin[0]!.sequence, 2601);
  flow.onPacket({
    sequence: 501,
    acknowledgement: 2602,
    flags: 0x10,
    window: 65535,
    payload: new Uint8Array(),
  });
  await ended;
  flow.abort();
});

test("a partial ACK slides the window and loss restarts at the first missing byte", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const link = lossy(() => false);
  const { flow } = host_flow(link.send);
  const connected = flow.startConnect("timeout");
  flow.onPacket({ ...segment(500, 101, SYN | ACK), window: 3000, mss: 1000 });
  await connected;
  const bytes = Uint8Array.from({ length: 5000 }, (_, i) => i % 251);
  const written = flow.write(bytes);
  const data = () => link.sent.filter((packet) => packet.payload.length);
  assert.deepEqual(
    data().map((packet) => packet.sequence),
    [101, 1101, 2101],
  );
  flow.onPacket({ ...segment(501, 1601, ACK), window: 2500 });
  assert.deepEqual(
    data().map((packet) => packet.sequence),
    [101, 1101, 2101, 3101],
  );
  for (const ack of [101, 1601, 5101]) {
    flow.onPacket({ ...segment(501, ack, ACK), window: ack === 1601 ? 2500 : 65535 });
  }
  assert.equal(data().length, 4);
  t.mock.timers.tick(1000);
  assert.equal(data().length, 5);
  assert.equal(data()[4]!.sequence, 1601);
  assert.deepEqual(data()[4]!.payload, bytes.subarray(1500, 2500));
  // The original flight can still be acknowledged during recovery.
  flow.onPacket(segment(501, 4101, ACK));
  assert.equal(data().at(-1)!.sequence, 4101);
  flow.onPacket(segment(501, 5101, ACK));
  await written;
  flow.abort();
});

test("teardown rejects pending work and ignores a late transmit completion", async () => {
  let finish_send!: () => void;
  const first_send = new Promise<void>((resolve) => {
    finish_send = resolve;
  });
  const sent: TcpOutgoingSegment[] = [];
  const owner = host_flow((segment) => {
    sent.push(segment);
    return first_send;
  });
  const connected = owner.flow.startConnect("handshake timed out");
  owner.flow.abort(new Error("detached"));
  await assert.rejects(connected, /detached/);
  assert.equal(owner.closed, 1);
  finish_send();
  await Promise.resolve();
  assert.equal(sent.length, 2); // SYN, then RST; completion must not retry SYN.
  assert.equal(owner.flow.closed, true);
});

test("teardown rejects both an outstanding write and its queued FIN", async () => {
  const owner = host_flow(async () => {});
  const connected = owner.flow.startConnect("handshake timed out");
  owner.flow.onPacket({
    sequence: 500,
    acknowledgement: 101,
    flags: 0x12,
    window: 65535,
    payload: new Uint8Array(),
  });
  await connected;
  const written = owner.flow.write(new Uint8Array(2500));
  const ended = owner.flow.end();
  owner.flow.abort(new Error("detached"));
  await assert.rejects(written, /detached/);
  await assert.rejects(ended, /detached/);
  assert.equal(owner.closed, 1);
});

test("a synchronous peer ACK cannot race ahead of pending send registration", async () => {
  let flow!: TcpFlow;
  const sent: TcpOutgoingSegment[] = [];
  const owner = host_flow(async (segment) => {
    sent.push(segment);
    if (segment.payload.byteLength > 0) {
      flow.onPacket({
        sequence: 501,
        acknowledgement: segment.sequence + segment.payload.byteLength,
        flags: 0x10,
        window: 65535,
        payload: new Uint8Array(),
      });
    }
  });
  flow = owner.flow;
  const connected = flow.startConnect("handshake timed out");
  flow.onPacket({
    sequence: 500,
    acknowledgement: 101,
    flags: 0x12,
    window: 65535,
    payload: new Uint8Array(),
  });
  await connected;
  await flow.write(new Uint8Array(2500));
  assert.deepEqual(
    sent
      .filter((segment) => segment.payload.byteLength > 0)
      .map((segment) => segment.payload.byteLength),
    [1460, 1040],
  );
  flow.abort();
});

const SYN = 0x02;
const ACK = 0x10;
const FIN = 0x01;
const RST = 0x04;

/** Lets transmit completions register their retransmission timers. */
function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

function segment(
  sequence: number,
  acknowledgement: number,
  flags: number,
  payload = new Uint8Array(),
) {
  return { sequence, acknowledgement, flags, window: 65535, payload };
}

/** A send callback that loses the segments `lose` selects, and records every attempt. */
function lossy(lose: (segment: TcpOutgoingSegment, attempt: number) => boolean) {
  const sent: TcpOutgoingSegment[] = [];
  const delivered: TcpOutgoingSegment[] = [];
  const send = async (segment: TcpOutgoingSegment) => {
    sent.push(segment);
    if (!lose(segment, sent.length - 1)) delivered.push(segment);
  };
  return { sent, delivered, send };
}

test("a lost SYN is resent with its sequence after the RTO, and a clean exchange is sent once", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const link = lossy((_, attempt) => attempt === 0);
  const { flow } = host_flow(link.send);
  const connected = flow.startConnect("handshake timed out");
  await flush();
  assert.equal(link.delivered.length, 0);
  t.mock.timers.tick(999);
  await flush();
  assert.equal(link.sent.length, 1);
  t.mock.timers.tick(1);
  await flush();
  assert.deepEqual(
    link.sent.map((segment) => [segment.flags, segment.sequence]),
    [
      [SYN, 100],
      [SYN, 100],
    ],
  );
  flow.onPacket(segment(500, 101, SYN | ACK));
  const connection = await connected;

  // Without loss, data and FIN go out exactly once, and no timer fires again.
  const before = link.sent.length;
  const writer = connection.writable.getWriter();
  const written = writer.write(new Uint8Array(1000));
  await flush();
  flow.onPacket(segment(501, 1101, ACK));
  await written;
  const closed = writer.close();
  await flush();
  flow.onPacket(segment(501, 1102, ACK));
  await closed;
  t.mock.timers.tick(60_000);
  await flush();
  const after = link.sent.slice(before);
  assert.deepEqual(
    after.map((segment) => [segment.flags & (SYN | FIN), segment.sequence, segment.payload.length]),
    [
      [0, 101, 1000],
      [FIN, 1101, 0],
    ],
  );
  flow.abort();
});

test("an unanswered SYN backs off and the handshake times out after 30 seconds", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const link = lossy(() => true);
  const owner = host_flow(link.send);
  const connected = owner.flow.startConnect("timed out connecting to 192.0.2.2:3000");
  const settled = connected.then(
    () => undefined,
    (error: Error) => error,
  );
  const syn_times: number[] = [];
  for (let now = 0; now < 30_000; now += 100) {
    await flush();
    while (link.sent.length > syn_times.length) syn_times.push(now);
    t.mock.timers.tick(100);
  }
  await flush();
  assert.deepEqual(syn_times, [0, 1_000, 3_000, 7_000, 15_000]);
  assert.ok(
    link.sent.slice(0, 5).every((segment) => segment.flags === SYN && segment.sequence === 100),
  );
  const error = await settled;
  assert.match(String(error), /timed out connecting to 192\.0\.2\.2:3000/);
  assert.equal(owner.closed, 1);
  assert.equal(link.sent.at(-1)!.flags, RST | ACK);
});

test("unacknowledged data is resent unchanged, then the flow resets after 30 seconds", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let lose = false;
  const link = lossy(() => lose);
  const owner = host_flow(link.send);
  const connected = owner.flow.startConnect("handshake timed out");
  await flush();
  owner.flow.onPacket(segment(500, 101, SYN | ACK));
  const connection = await connected;
  const readable = connection.readable.getReader();
  lose = true;
  const payload = Uint8Array.from({ length: 1000 }, (_, index) => index % 251);
  const written = owner.flow.write(payload);
  const write_error = written.then(
    () => undefined,
    (error: Error) => error,
  );
  for (let elapsed = 0; elapsed <= 30_000; elapsed += 100) {
    await flush();
    t.mock.timers.tick(100);
  }
  await flush();
  const data = link.sent.filter((segment) => segment.payload.byteLength > 0);
  assert.ok(data.length >= 4, `expected retransmissions, saw ${data.length} sends`);
  for (const resent of data) {
    assert.equal(resent.sequence, 101);
    assert.deepEqual(resent.payload, payload);
  }
  assert.match(String(await write_error), /timed out waiting for TCP acknowledgement/);
  await assert.rejects(readable.read(), /timed out waiting for TCP acknowledgement/);
  assert.equal(link.sent.at(-1)!.flags, RST | ACK);
  assert.equal(owner.closed, 1);
});

function guest_flow(send: (segment: TcpOutgoingSegment) => Promise<void>) {
  const flow = new TcpFlow({
    key: "guest",
    localAddr: { transport: "tcp", hostname: "192.0.2.1", port: 80 },
    remoteAddr: { transport: "tcp", hostname: "192.0.2.2", port: 40000 },
    initialSendSequence: 1000,
    initialReceiveSequence: 501,
    peerWindow: 65535,
    activeOpen: false,
    send,
    onClose() {},
  });
  flow.startAccept("timed out connecting");
  return flow;
}

test("a lost SYN-ACK to a guest-initiated session is resent until the guest acknowledges it", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const link = lossy((_, attempt) => attempt === 0);
  const flow = guest_flow(link.send);
  const { writable } = flow.connection();
  const writer = writable.getWriter();
  const written = writer.write(new TextEncoder().encode("hi"));
  await flush();
  t.mock.timers.tick(1_000);
  await flush();
  assert.deepEqual(
    link.sent.map((segment) => [segment.flags, segment.sequence, segment.acknowledgement]),
    [
      [SYN | ACK, 1000, 501],
      [SYN | ACK, 1000, 501],
    ],
  );
  flow.onPacket(segment(501, 1001, ACK));
  await flush();
  flow.onPacket(segment(501, 1003, ACK));
  await written;
  assert.equal(flow.signal.aborted, false);
  flow.abort();
});

test("a graceful close leaves the session signal alone until the guest detaches", async () => {
  const link = lossy(() => false);
  const flow = guest_flow(link.send);
  const { readable, writable } = flow.connection();
  const writer = writable.getWriter();
  const reader = readable.getReader();
  const read = reader.read();
  await flush();
  flow.onPacket(segment(501, 1001, ACK));
  const closed = writer.close();
  await flush();
  flow.onPacket(segment(501, 1002, ACK));
  await closed;
  flow.onPacket(segment(501, 1002, FIN | ACK));
  await flush();
  assert.equal((await read).done, true);
  assert.equal(flow.closed, true);
  assert.equal(flow.signal.aborted, false);
  const detached = new Error("guest detached from network");
  flow.detach(detached);
  assert.equal(flow.signal.reason, detached);
});

test("a guest reset aborts the session signal and errors both streams", async () => {
  const link = lossy(() => false);
  const flow = guest_flow(link.send);
  const { readable, writable } = flow.connection();
  const writer = writable.getWriter();
  const reader = readable.getReader();
  const read = reader.read();
  await flush();
  flow.onPacket(segment(501, 1001, ACK));
  flow.onPacket(segment(501, 1001, RST));
  assert.equal(flow.signal.aborted, true);
  await assert.rejects(read, /peer reset TCP connection/);
  await assert.rejects(writer.closed, /peer reset TCP connection/);
});

test("probes a zero window only while a write waits and resumes without consuming a byte", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const link = lossy(() => false);
  const { flow } = host_flow(link.send);
  const connected = flow.startConnect("handshake timed out");
  flow.onPacket({ ...segment(500, 101, SYN | ACK), window: 0 });
  await connected;
  await flush();
  const start = link.sent.length;
  t.mock.timers.tick(60_000);
  assert.equal(link.sent.length, start);

  const written = flow.write(Uint8Array.of(9, 8, 7));
  t.mock.timers.tick(999);
  assert.equal(link.sent.length, start);
  t.mock.timers.tick(1);
  await flush();
  assert.deepEqual(link.sent.slice(start), [segment(100, 501, ACK)]);

  // The reply to the first probe was lost. Back off independently of the
  // retransmission timer for a segment already in flight.
  t.mock.timers.tick(1_999);
  assert.equal(link.sent.length, start + 1);
  t.mock.timers.tick(1);
  await flush();
  assert.deepEqual(link.sent.at(-1), segment(100, 501, ACK));
  assert.equal(link.sent.length, start + 2);

  flow.onPacket(segment(501, 101, ACK));
  assert.deepEqual(link.sent.at(-1), segment(101, 501, ACK | 0x08, Uint8Array.of(9, 8, 7)));
  flow.onPacket(segment(501, 104, ACK));
  await written;
  t.mock.timers.tick(120_000);
  assert.equal(link.sent.length, start + 3);
  flow.abort();
});

test("replies to the guest's window probe and stops probing on teardown", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const link = lossy(() => false);
  const { flow } = host_flow(link.send);
  const connected = flow.startConnect("handshake timed out");
  flow.onPacket(segment(0xffffffff, 101, SYN | ACK));
  await connected;
  const count = link.sent.length;
  flow.onPacket({ ...segment(0xffffffff, 101, ACK), window: 0 });
  assert.equal(link.sent.length, count + 1);
  assert.deepEqual(link.sent.at(-1), segment(101, 0, ACK));

  const closed = flow.end();
  t.mock.timers.tick(1000);
  await flush();
  assert.deepEqual(link.sent.at(-1), segment(100, 0, ACK));
  flow.abort();
  await assert.rejects(closed, /reset/);
  const sent = link.sent.length;
  t.mock.timers.tick(120_000);
  assert.equal(link.sent.length, sent);
});

test("keeps data and a FIN that follow the SYN-ACK before the handshake settles", async () => {
  const { flow } = host_flow(async () => {});
  const connected = flow.startConnect("handshake timed out");
  flow.onPacket(segment(500, 101, SYN | ACK));
  flow.onPacket(segment(501, 101, ACK, Uint8Array.of(1, 2, 3)));
  flow.onPacket(segment(504, 101, FIN | ACK));
  const connection = await connected;
  assert.deepEqual(
    new Uint8Array(await new Response(connection.readable).arrayBuffer()),
    Uint8Array.of(1, 2, 3),
  );
  flow.abort();
});

/** An accepted flow after its handshake, with one byte read and none buffered. */
async function accepted_flow() {
  const link = lossy(() => false);
  const flow = guest_flow(link.send);
  const { readable, writable } = flow.connection();
  const reader = readable.getReader();
  const first = reader.read();
  await flush();
  flow.onPacket(segment(501, 1001, ACK));
  flow.onPacket(segment(501, 1001, ACK, Uint8Array.of(1)));
  assert.deepEqual((await first).value, Uint8Array.of(1));
  await flush();
  return { flow, link, reader, writer: writable.getWriter() };
}

test("an accepted flow's reply offers a window while its handler is not reading", async () => {
  const { flow, link, writer } = await accepted_flow();
  // The handler awaits this write before it reads again. The peer can only
  // carry the ACK on its next request if the window lets it send one.
  const written = writer.write(Uint8Array.of(2));
  await flush();
  assert.deepEqual(link.sent.at(-1), segment(1001, 502, ACK | 0x08, Uint8Array.of(2)));
  flow.onPacket(segment(502, 1002, ACK, Uint8Array.of(3)));
  await written;
  assert.equal(link.sent.at(-1)!.acknowledgement, 503);
  assert.equal(link.sent.at(-1)!.window, 65534);
  flow.abort();
});

test("an accepted flow offers a window before its handler first reads", async () => {
  const link = lossy(() => false);
  const flow = guest_flow(link.send);
  const { readable, writable } = flow.connection();
  await flush();
  assert.equal(link.sent.length, 0);
  const written = writable.getWriter().write(Uint8Array.of(1));
  await flush();
  assert.deepEqual(link.sent, [segment(1000, 501, SYN | ACK)]);
  flow.onPacket(segment(501, 1001, ACK));
  await flush();
  flow.onPacket(segment(501, 1002, ACK, Uint8Array.of(2)));
  await written;
  assert.deepEqual((await readable.getReader().read()).value, Uint8Array.of(2));
  flow.abort();
});

test("an accepted flow buffers one window for an idle reader, then reopens it once", async () => {
  const { flow, link, reader } = await accepted_flow();
  const start = link.sent.length;
  const payload = Uint8Array.from({ length: 65535 }, (_, index) => index % 251);
  const edge = 502 + payload.byteLength;
  // The whole window was in flight at once: none of it may be dropped.
  for (let offset = 0; offset < payload.byteLength; offset += 1460) {
    flow.onPacket(segment(502 + offset, 1001, ACK, payload.slice(offset, offset + 1460)));
    const { acknowledgement, window } = link.sent.at(-1)!;
    assert.equal(acknowledgement, Math.min(edge, 502 + offset + 1460));
    assert.equal(acknowledgement + window, edge);
  }
  assert.equal(link.sent.at(-1)!.window, 0);

  // Data past the window is refused, and a window probe gets an answer.
  flow.onPacket(segment(edge, 1001, ACK, Uint8Array.of(9)));
  assert.deepEqual(link.sent.at(-1), { ...segment(1001, edge, ACK), window: 0 });
  flow.onPacket(segment(edge - 1, 1001, ACK));
  assert.deepEqual(link.sent.at(-1), { ...segment(1001, edge, ACK), window: 0 });
  await flush();
  const full = link.sent.length;
  assert.equal(full, start + 45 + 2);

  const received: number[] = [];
  while (received.length < payload.byteLength) received.push(...(await reader.read()).value!);
  assert.deepEqual(Uint8Array.from(received), payload);
  const waiting = reader.read();
  await flush();
  assert.deepEqual(link.sent.slice(full), [segment(1001, edge, ACK)]);

  flow.onPacket(segment(edge, 1001, ACK, Uint8Array.of(9)));
  assert.deepEqual((await waiting).value, Uint8Array.of(9));
  flow.abort();
});

test("a reader that keeps up sends no window updates", async () => {
  const { flow, link, reader } = await accepted_flow();
  const start = link.sent.length;
  for (let index = 0; index < 100; index++) {
    // Each segment arrives between reads, so it is briefly buffered.
    flow.onPacket(segment(502 + index * 1000, 1001, ACK, new Uint8Array(1000)));
    assert.equal((await reader.read()).value!.byteLength, 1000);
    await flush();
  }
  assert.equal(link.sent.length, start + 100);
  flow.abort();
});

test("a connected flow reopens a closed window at half the buffer", async () => {
  const link = lossy(() => false);
  const { flow } = host_flow(link.send);
  const connected = flow.startConnect("handshake timed out");
  flow.onPacket(segment(500, 101, SYN | ACK));
  const reader = (await connected).readable.getReader();
  for (let offset = 0; offset < 65535; offset += 1285) {
    flow.onPacket(segment(501 + offset, 101, ACK, new Uint8Array(1285)));
  }
  assert.equal(link.sent.at(-1)!.window, 0);
  await flush();
  const full = link.sent.length;
  for (let index = 0; index < 25; index++) await reader.read();
  await flush();
  assert.equal(link.sent.length, full);
  await reader.read();
  await flush();
  assert.deepEqual(link.sent.slice(full), [{ ...segment(101, 501 + 65535, ACK), window: 33410 }]);
  for (let index = 26; index < 51; index++) await reader.read();
  await flush();
  assert.equal(link.sent.length, full + 1);
  flow.abort();
});
