// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { test } from "node:test";
import { ethernetNetwork } from "../../src/network/ethernet.ts";
import type { EthernetNetwork, MacAddress } from "../../src/internal/ethernet.ts";
import { ipv4Host } from "../../src/network/ipv4.ts";
import type { TcpSession } from "../../src/network/types.ts";
import { ACK, ethernet, FIN, ipv4, parse, rawPort, RST, settle, SYN, tcp } from "./wire.ts";

const GATEWAY_MAC: MacAddress = [0x02, 0, 0, 0, 0, 1];
const RAW_MAC: MacAddress = [0x02, 0, 0, 0, 0, 0xee];

function pair() {
  const lan = ethernetNetwork();
  const a = ipv4Host(lan, "192.0.2.10/24");
  const b = ipv4Host(lan, "192.0.2.20/24");
  return {
    lan,
    a,
    b,
    [Symbol.dispose]() {
      a.close();
      b.close();
      lan.close();
    },
  };
}

/** A switch whose ports drop the frames `drop` picks on receipt. */
function lossy(lan: EthernetNetwork, drop: (frame: Uint8Array) => boolean): EthernetNetwork {
  return {
    addPort: (receive) =>
      lan.addPort((frame, source) => (drop(frame) ? undefined : receive(frame, source))),
    close: () => lan.close(),
    [Symbol.dispose]: () => lan.close(),
  };
}

test("half-closes each direction independently", async () => {
  using net = pair();
  const done = Promise.withResolvers<string>();
  net.b.listenTcp(80, async (session) => {
    const request = await new Response(session.readable).text();
    done.resolve(request);
    const writer = session.writable.getWriter();
    await writer.write(new TextEncoder().encode(`got ${request}`));
    await writer.close();
  });
  const connection = await net.a.connect(net.b.address, { port: 80 });
  const writer = connection.writable.getWriter();
  await writer.write(new TextEncoder().encode("hello"));
  await writer.close();
  assert.equal(await done.promise, "hello");
  assert.equal(await new Response(connection.readable).text(), "got hello");
});

test("sessions accept lazily, and refusing before I/O resets the connect", async () => {
  using net = pair();
  let seen: TcpSession | undefined;
  net.b.listenTcp(81, (session) => {
    seen = session;
    throw new Error("not today");
  });
  await assert.rejects(net.a.connect(net.b.address, { port: 81 }), /reset/);
  assert.deepEqual(seen!.target, { hostname: "192.0.2.20", port: 81 });
  // Nothing listening is refused too.
  await assert.rejects(net.a.connect(net.b.address, { port: 82 }), /reset/);
});

test("carries a large transfer under backpressure", async () => {
  using net = pair();
  const size = 512 * 1024;
  const payload = new Uint8Array(size);
  for (let offset = 0; offset < size; offset += 65536) {
    crypto.getRandomValues(payload.subarray(offset, offset + 65536));
  }
  const received = Promise.withResolvers<Uint8Array>();
  net.b.listenTcp(90, async (session) => {
    const chunks: Uint8Array[] = [];
    const reader = session.readable.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      // A slow consumer.
      if (chunks.length % 16 === 0) await new Promise((resolve) => setTimeout(resolve, 1));
    }
    const all = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.byteLength, 0));
    let offset = 0;
    for (const chunk of chunks) {
      all.set(chunk, offset);
      offset += chunk.byteLength;
    }
    received.resolve(all);
    await session.writable.getWriter().close();
  });
  const connection = await net.a.connect(net.b.address, { port: 90 });
  const writer = connection.writable.getWriter();
  for (let offset = 0; offset < size; offset += 50_000) {
    await writer.write(payload.subarray(offset, offset + 50_000));
  }
  await writer.close();
  assert.deepEqual(await received.promise, payload);
  assert.equal(await new Response(connection.readable).text(), "");
});

test("recovers a lost data segment by retransmission", async () => {
  const base = ethernetNetwork();
  let dropped = 0;
  const lan = lossy(base, (frame) => {
    const parsed = parse(frame);
    if (dropped === 0 && parsed.tcp && parsed.tcp.payload.byteLength > 0) {
      dropped++;
      return true;
    }
    return false;
  });
  using a = ipv4Host(lan, "192.0.2.10/24");
  using b = ipv4Host(lan, "192.0.2.20/24");
  using _ = b.listenTcp(7, async (session) => {
    await session.readable.pipeTo(session.writable);
  });
  const connection = await a.connect(b.address, { port: 7 });
  const writer = connection.writable.getWriter();
  await writer.write(new TextEncoder().encode("again"));
  await writer.close();
  assert.equal(await new Response(connection.readable).text(), "again");
  assert.equal(dropped, 1);
  base.close();
});

test("aborting the connect signal resets the connection", async () => {
  using net = pair();
  const signal = Promise.withResolvers<AbortSignal>();
  net.b.listenTcp(5, async (session) => {
    signal.resolve(session.signal);
    await session.readable.pipeTo(session.writable).catch(() => {});
  });
  const controller = new AbortController();
  const connection = await net.a.connect(net.b.address, { port: 5, signal: controller.signal });
  const writer = connection.writable.getWriter();
  await writer.write(Uint8Array.of(1));
  controller.abort(new Error("bye"));
  await assert.rejects(writer.closed, /bye/);
  const remote = await signal.promise;
  await settle();
  assert.equal(remote.aborted, true);
});

test("forwards traffic for other addresses and refuses its own unused ports", async () => {
  using lan = ethernetNetwork();
  using gateway = ipv4Host(lan, "192.0.2.1/24", { macAddress: GATEWAY_MAC });
  const targets: TcpSession["target"][] = [];
  using _forward = gateway.forwardTcp(async (session) => {
    targets.push(session.target);
    const writer = session.writable.getWriter();
    await writer.write(
      new TextEncoder().encode(`${session.target.hostname}:${session.target.port}`),
    );
    await writer.close();
  });
  let listened = 0;
  using _listen = gateway.listenTcp(22, async (session) => {
    listened++;
    await session.writable.getWriter().close();
  });
  using guest = ipv4Host(lan, "192.0.2.5/24");
  await assert.rejects(guest.connect(gateway.address, { port: 8080 }));
  await (await guest.connect(gateway.address, { port: 22 })).readable.cancel();
  assert.equal(listened, 1);

  // Traffic routed to the gateway's MAC for another IP keeps its target.
  const raw = rawPort(lan);
  await raw.send(
    ethernet(
      GATEWAY_MAC,
      RAW_MAC,
      0x0800,
      ipv4("192.0.2.9", "203.0.113.7", 6, tcp(4000, 443, 100, 0, SYN)),
    ),
  );
  const synack = await raw.next((frame) => !!frame.tcp);
  assert.equal(synack.ip!.source, "203.0.113.7");
  assert.deepEqual(synack.destination, RAW_MAC);
  assert.equal(synack.tcp!.flags, SYN | ACK);
  assert.equal(synack.tcp!.acknowledgement, 101);
  await raw.send(
    ethernet(
      GATEWAY_MAC,
      RAW_MAC,
      0x0800,
      ipv4("192.0.2.9", "203.0.113.7", 6, tcp(4000, 443, 101, synack.tcp!.sequence + 1, ACK)),
    ),
  );
  const data = await raw.next((frame) => (frame.tcp?.payload.byteLength ?? 0) > 0);
  assert.equal(new TextDecoder().decode(data.tcp!.payload), "203.0.113.7:443");
  assert.deepEqual(targets, [{ hostname: "203.0.113.7", port: 443 }]);
});

test("without a forwarding handler, routed SYNs are reset", async () => {
  using lan = ethernetNetwork();
  using _gateway = ipv4Host(lan, "192.0.2.1/24", { macAddress: GATEWAY_MAC });
  const raw = rawPort(lan);
  await raw.send(
    ethernet(
      GATEWAY_MAC,
      RAW_MAC,
      0x0800,
      ipv4("192.0.2.9", "203.0.113.7", 6, tcp(4000, 443, 100, 0, SYN)),
    ),
  );
  const reset = await raw.next((frame) => !!frame.tcp);
  assert.equal(reset.tcp!.flags, RST | ACK);
  assert.equal(reset.tcp!.acknowledgement, 101);
});

/** A raw guest's connection to port 80 of a new host at 192.0.2.1. */
async function raw_connection(lan: EthernetNetwork) {
  const raw = rawPort(lan);
  const send = (
    sequence: number,
    acknowledgement: number,
    flags: number,
    payload?: Uint8Array<ArrayBuffer>,
  ) =>
    raw.send(
      ethernet(
        GATEWAY_MAC,
        RAW_MAC,
        0x0800,
        ipv4("192.0.2.9", "192.0.2.1", 6, tcp(4000, 80, sequence, acknowledgement, flags, payload)),
      ),
    );
  await send(100, 0, SYN);
  const synack = await raw.next((frame) => !!frame.tcp);
  return { raw, send, next: synack.tcp!.sequence + 1 };
}

test("data on the ACK that completes the handshake is delivered", async () => {
  using lan = ethernetNetwork();
  using host = ipv4Host(lan, "192.0.2.1/24", { macAddress: GATEWAY_MAC });
  const received = Promise.withResolvers<string>();
  using _ = host.listenTcp(80, async (session) => {
    const { value } = await session.readable.getReader().read();
    received.resolve(new TextDecoder().decode(value));
  });
  const { raw, send, next } = await raw_connection(lan);
  await send(101, next, ACK, new TextEncoder().encode("hello"));
  assert.equal(await received.promise, "hello");
  const ack = await raw.next((frame) => !!frame.tcp);
  assert.equal(ack.tcp!.acknowledgement, 106);
});

test("a guest that never closes is reset a minute after its session's handler ends", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  using lan = ethernetNetwork();
  using host = ipv4Host(lan, "192.0.2.1/24", { macAddress: GATEWAY_MAC });
  using _ = host.listenTcp(80, async (session) => {
    await session.writable.getWriter().write(Uint8Array.of(1));
  });
  const { raw, send, next } = await raw_connection(lan);
  await send(101, next, ACK);
  await raw.next((frame) => frame.tcp?.payload.byteLength === 1);
  await send(101, next + 1, ACK);
  await raw.next((frame) => !!(frame.tcp!.flags & FIN));
  await send(101, next + 2, ACK);
  await settle();
  t.mock.timers.tick(59_999);
  await settle();
  assert.equal(raw.frames.length, 0);
  t.mock.timers.tick(1);
  await settle();
  assert.equal(raw.frames.length, 1);
  assert.ok(raw.frames[0]!.tcp!.flags & RST);
});

test("a session aborts when its peer's port closes", async () => {
  using lan = ethernetNetwork();
  using host = ipv4Host(lan, "192.0.2.1/24", { macAddress: GATEWAY_MAC });
  const signal = Promise.withResolvers<AbortSignal>();
  using _ = host.listenTcp(80, (session) => {
    signal.resolve(session.signal);
    return new Promise<void>((resolve) =>
      session.signal.addEventListener("abort", () => resolve()),
    );
  });
  const raw = rawPort(lan);
  await raw.send(
    ethernet(
      GATEWAY_MAC,
      RAW_MAC,
      0x0800,
      ipv4("192.0.2.9", "192.0.2.1", 6, tcp(4000, 80, 100, 0, SYN)),
    ),
  );
  const session = await signal.promise;
  assert.equal(session.aborted, false);
  raw.port.close();
  assert.equal(session.aborted, true);
  assert.match(String(session.reason), /left the network/);
});

test("closing the host aborts sessions still running after a graceful close", async () => {
  using net = pair();
  const signal = Promise.withResolvers<AbortSignal>();
  net.b.listenTcp(80, async (session) => {
    await session.writable.getWriter().close();
    await new Response(session.readable).text();
    signal.resolve(session.signal);
    // Still flushing something of its own.
    await new Promise<void>((resolve) => session.signal.addEventListener("abort", () => resolve()));
  });
  const connection = await net.a.connect(net.b.address, { port: 80 });
  await connection.writable.getWriter().close();
  assert.equal(await new Response(connection.readable).text(), "");
  const session = await signal.promise;
  assert.equal(session.aborted, false);
  net.b.close();
  assert.equal(session.aborted, true);
});
