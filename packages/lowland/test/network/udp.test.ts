// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { test } from "node:test";
import { ethernetNetwork } from "../../src/network/ethernet.ts";
import type { MacAddress } from "../../src/internal/ethernet.ts";
import { ipv4Host } from "../../src/network/ipv4.ts";
import type { UdpDatagram, UdpSession } from "../../src/network/types.ts";
import { BROADCAST, ethernet, ipv4, rawPort, settle, udp } from "./wire.ts";

const GATEWAY_MAC: MacAddress = [0x02, 0, 0, 0, 0, 1];
const CLIENT_MAC: MacAddress = [0x02, 0, 0, 0, 0, 0x33];

const text = (data: Uint8Array) => new TextDecoder().decode(data);
const bytes = (value: string) => new TextEncoder().encode(value);

test("a bound port answers a connected peer datagram by datagram", async () => {
  using lan = ethernetNetwork();
  using server = ipv4Host(lan, "192.0.2.1/24");
  using client = ipv4Host(lan, "192.0.2.2/24", { macAddress: CLIENT_MAC });
  const seen: UdpDatagram[] = [];
  using _ = server.bindUdp(53, async (datagram) => {
    seen.push(datagram);
    await datagram.reply(bytes(`re: ${text(datagram.data)}`));
  });
  const connection = await client.connect(server.address, { port: 53, transport: "udp" });
  assert.equal(connection.remoteAddr.port, 53);
  const writer = connection.writable.getWriter();
  await writer.write(bytes("one"));
  await writer.write(bytes("two"));
  const reader = connection.readable.getReader();
  assert.equal(text((await reader.read()).value!), "re: one");
  assert.equal(text((await reader.read()).value!), "re: two");
  assert.deepEqual(seen[0]!.source, { hostname: "192.0.2.2", port: connection.localAddr.port });
  assert.deepEqual(seen[0]!.target, { hostname: "192.0.2.1", port: 53 });
  assert.deepEqual(seen[0]!.macAddress, CLIENT_MAC);
  await writer.close();
  assert.equal((await reader.read()).done, true);
  using rebound = client.bindUdp(connection.localAddr.port, () => {});
  connection.close();
  await assert.rejects(writer.write(bytes("three")));
});

test("a bound port hears broadcasts from addressless clients and can answer them", async () => {
  using lan = ethernetNetwork();
  using server = ipv4Host(lan, "192.0.2.1/24", { macAddress: GATEWAY_MAC });
  const received = Promise.withResolvers<UdpDatagram>();
  using _ = server.bindUdp(67, (datagram) => received.resolve(datagram));
  const raw = rawPort(lan);
  await raw.send(
    ethernet(
      BROADCAST,
      CLIENT_MAC,
      0x0800,
      ipv4("0.0.0.0", "255.255.255.255", 17, udp(68, 67, bytes("discover"))),
    ),
  );
  const datagram = await received.promise;
  assert.deepEqual(datagram.source, { hostname: "0.0.0.0", port: 68 });
  assert.deepEqual(datagram.target, { hostname: "255.255.255.255", port: 67 });
  assert.deepEqual(datagram.macAddress, CLIENT_MAC);

  await datagram.reply(bytes("offer"), { hostname: "255.255.255.255" });
  const broadcast = await raw.next((frame) => !!frame.udp);
  assert.deepEqual(broadcast.destination, BROADCAST);
  assert.equal(broadcast.ip!.source, "192.0.2.1");
  assert.equal(broadcast.ip!.destination, "255.255.255.255");
  assert.deepEqual([broadcast.udp!.source_port, broadcast.udp!.destination_port], [67, 68]);

  await datagram.reply(bytes("ack"), { hostname: "192.0.2.50", macAddress: CLIENT_MAC });
  const unicast = await raw.next((frame) => !!frame.udp);
  assert.deepEqual(unicast.destination, CLIENT_MAC);
  assert.equal(unicast.ip!.destination, "192.0.2.50");
  assert.equal(text(unicast.udp!.payload), "ack");

  raw.port.close();
  assert.equal(datagram.signal.aborted, true);
});

test("forwards unmatched flows as sessions, keyed by tuple, local bindings first", async () => {
  using lan = ethernetNetwork();
  using gateway = ipv4Host(lan, "192.0.2.1/24", { macAddress: GATEWAY_MAC });
  const sessions: UdpSession[] = [];
  using _forward = gateway.forwardUdp(async (session) => {
    sessions.push(session);
    const writer = session.writable.getWriter();
    for await (const datagram of session.readable) {
      await writer.write(bytes(`${session.target.port}:${text(datagram)}`));
    }
  });
  let bound = 0;
  using _bind = gateway.bindUdp(53, () => {
    bound++;
  });
  using client = ipv4Host(lan, "192.0.2.2/24");
  const flow = await client.connect(gateway.address, { port: 5353, transport: "udp" });
  const writer = flow.writable.getWriter();
  const reader = flow.readable.getReader();
  await writer.write(bytes("a"));
  assert.equal(text((await reader.read()).value!), "5353:a");
  await writer.write(bytes("b"));
  assert.equal(text((await reader.read()).value!), "5353:b");
  assert.equal(sessions.length, 1);
  assert.deepEqual(sessions[0]!.target, { hostname: "192.0.2.1", port: 5353 });

  const dns = await client.connect(gateway.address, { port: 53, transport: "udp" });
  await dns.writable.getWriter().write(bytes("q"));
  await settle();
  assert.equal(bound, 1);
  assert.equal(sessions.length, 1);

  // Traffic for another IP through the gateway's MAC keeps its target.
  const raw = rawPort(lan);
  await raw.send(
    ethernet(
      GATEWAY_MAC,
      CLIENT_MAC,
      0x0800,
      ipv4("192.0.2.9", "198.51.100.4", 17, udp(1000, 123, bytes("t"))),
    ),
  );
  const reply = await raw.next((frame) => !!frame.udp);
  assert.equal(reply.ip!.source, "198.51.100.4");
  assert.equal(text(reply.udp!.payload), "123:t");
  assert.deepEqual(sessions[1]!.target, { hostname: "198.51.100.4", port: 123 });
  raw.port.close();
  assert.equal(sessions[1]!.signal.aborted, true);
});

test("idle sessions expire and a later datagram starts a fresh one", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  using lan = ethernetNetwork();
  using gateway = ipv4Host(lan, "192.0.2.1/24", { macAddress: GATEWAY_MAC });
  const sessions: UdpSession[] = [];
  using _ = gateway.forwardUdp((session) => {
    sessions.push(session);
    return new Promise<void>((resolve) =>
      session.signal.addEventListener("abort", () => resolve()),
    );
  });
  const raw = rawPort(lan);
  const send = () =>
    raw.send(
      ethernet(
        GATEWAY_MAC,
        CLIENT_MAC,
        0x0800,
        ipv4("192.0.2.9", "198.51.100.4", 17, udp(1000, 123, bytes("x"))),
      ),
    );
  await send();
  await settle();
  t.mock.timers.tick(40_000);
  await send();
  await settle();
  t.mock.timers.tick(40_000);
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0]!.signal.aborted, false);
  t.mock.timers.tick(20_000);
  assert.equal(sessions[0]!.signal.aborted, true);
  assert.match(String(sessions[0]!.signal.reason), /expired/);
  await send();
  await settle();
  assert.equal(sessions.length, 2);
});

test("a session's receive queue is bounded and drops excess datagrams", async () => {
  using lan = ethernetNetwork();
  using gateway = ipv4Host(lan, "192.0.2.1/24", { macAddress: GATEWAY_MAC });
  const session = Promise.withResolvers<UdpSession>();
  const hold = Promise.withResolvers<void>();
  using _ = gateway.forwardUdp((value) => {
    session.resolve(value);
    return hold.promise;
  });
  const raw = rawPort(lan);
  for (let i = 0; i < 100; i++) {
    await raw.send(
      ethernet(
        GATEWAY_MAC,
        CLIENT_MAC,
        0x0800,
        ipv4("192.0.2.9", "198.51.100.4", 17, udp(1000, 123, Uint8Array.of(i))),
      ),
    );
  }
  const reader = (await session.promise).readable.getReader();
  const got: number[] = [];
  for (let i = 0; i < 64; i++) got.push((await reader.read()).value![0]!);
  assert.deepEqual(
    got,
    Array.from({ length: 64 }, (_, i) => i),
  );
  hold.resolve();
  assert.equal((await reader.read()).done, true);
});
