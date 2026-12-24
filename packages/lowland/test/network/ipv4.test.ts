// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { test } from "node:test";
import { ethernetNetwork } from "../../src/network/ethernet.ts";
import type { MacAddress } from "../../src/internal/ethernet.ts";
import { ipv4Host } from "../../src/network/ipv4.ts";
import { BROADCAST, ethernet, ipv4, rawPort, settle, SYN, tcp, udp } from "./wire.ts";

const A_MAC: MacAddress = [0x02, 0, 0, 0, 0, 0x0a];
const B_MAC: MacAddress = [0x02, 0, 0, 0, 0, 0x0b];
const RAW_MAC: MacAddress = [0x02, 0, 0, 0, 0, 0xee];

function arp_request(sender_mac: MacAddress, sender_ip: number[], target_ip: number[]) {
  return ethernet(
    BROADCAST,
    sender_mac,
    0x0806,
    Uint8Array.from([
      0,
      1,
      8,
      0,
      6,
      4,
      0,
      1,
      ...sender_mac,
      ...sender_ip,
      0,
      0,
      0,
      0,
      0,
      0,
      ...target_ip,
    ]),
  );
}

test("a host validates its CIDR and reports its address", () => {
  using lan = ethernetNetwork();
  using host = ipv4Host(lan, "10.0.0.7/8", { macAddress: A_MAC });
  assert.equal(host.address, "10.0.0.7");
  assert.equal(host.prefixLength, 8);
  assert.deepEqual(host.macAddress, A_MAC);
  assert.throws(() => ipv4Host(lan, "10.0.0.7"), /invalid IPv4 CIDR/);
  assert.throws(() => ipv4Host(lan, "10.0.0.0/24"), /network or its broadcast/);
  assert.throws(() => ipv4Host(lan, "10.0.0.255/24"), /network or its broadcast/);
});

test("answers ARP for its own address only", async () => {
  using lan = ethernetNetwork();
  using _host = ipv4Host(lan, "192.0.2.1/24", { macAddress: A_MAC });
  const raw = rawPort(lan);
  await raw.send(arp_request(RAW_MAC, [192, 0, 2, 9], [192, 0, 2, 77]));
  await raw.send(arp_request(RAW_MAC, [192, 0, 2, 9], [192, 0, 2, 1]));
  await settle();
  assert.equal(raw.frames.length, 1);
  const reply = raw.frames[0]!;
  assert.equal(reply.type, 0x0806);
  assert.deepEqual(reply.destination, RAW_MAC);
  assert.deepEqual(reply.source, A_MAC);
});

test("resolves an arbitrary on-link peer by ARP and reaches it", async () => {
  using lan = ethernetNetwork();
  using a = ipv4Host(lan, "192.0.2.10/24");
  using b = ipv4Host(lan, "192.0.2.200/24");
  using _listener = b.listenTcp(7, async (session) => {
    await session.readable.pipeTo(session.writable);
  });
  const connection = await a.connect(b.address, { port: 7 });
  assert.equal(connection.remoteAddr.hostname, "192.0.2.200");
  assert.equal(connection.localAddr.hostname, "192.0.2.10");
  const writer = connection.writable.getWriter();
  await writer.write(new TextEncoder().encode("ping"));
  await writer.close();
  const echoed = await new Response(connection.readable).text();
  assert.equal(echoed, "ping");
});

test("finds a peer again after it moves to another port or MAC address", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  using lan = ethernetNetwork();
  using a = ipv4Host(lan, "192.0.2.10/24", { macAddress: A_MAC });
  const reach = async (macAddress: MacAddress) => {
    const b = ipv4Host(lan, "192.0.2.20/24", { macAddress });
    b.listenTcp(7, (session) => session.readable.pipeTo(session.writable));
    const connection = await a.connect(b.address, { port: 7 });
    await connection.writable.getWriter().close();
    assert.equal(await new Response(connection.readable).text(), "");
    return b;
  };
  // A guest that restarts at once has the same address behind a new port.
  (await reach(B_MAC)).close();
  using _moved = await reach(RAW_MAC);
  // An address can also move without its old port closing, so entries expire.
  t.mock.timers.tick(30_000);
  const raw = rawPort(lan);
  void a.connect("192.0.2.20", { port: 7 }).catch(() => {});
  await settle();
  assert.equal(raw.frames.filter((frame) => frame.type === 0x0806).length, 1);
});

test("fails to resolve a peer nobody answers for, after three requests", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  using lan = ethernetNetwork();
  using a = ipv4Host(lan, "192.0.2.10/24", { macAddress: A_MAC });
  const raw = rawPort(lan);
  const connecting = a.connect("192.0.2.99", { port: 80 });
  void connecting.catch(() => {});
  for (let i = 0; i < 3; i++) {
    await settle();
    t.mock.timers.tick(1_000);
  }
  await assert.rejects(connecting, /no ARP reply from 192\.0\.2\.99/);
  assert.equal(raw.frames.filter((frame) => frame.type === 0x0806).length, 3);
});

test("refuses destinations that are off-link, broadcast or itself", async () => {
  using lan = ethernetNetwork();
  using a = ipv4Host(lan, "192.0.2.10/24");
  await assert.rejects(a.connect("198.51.100.1", { port: 80 }), /not on 192\.0\.2\.10\/24/);
  await assert.rejects(a.connect("192.0.2.255", { port: 80 }), /cannot connect/);
  await assert.rejects(a.connect("192.0.2.10", { port: 80 }), /is this host/);
  await assert.rejects(a.connect("nope", { port: 80 }), /invalid IPv4 address/);
});

test("ignores flooded frames addressed to another MAC", async () => {
  using lan = ethernetNetwork();
  using host = ipv4Host(lan, "192.0.2.1/24", { macAddress: A_MAC });
  let calls = 0;
  using _ = host.listenTcp(80, () => {
    calls++;
  });
  using _forward = host.forwardTcp(() => {
    calls++;
  });
  const raw = rawPort(lan);
  // An unknown destination MAC floods to every port, including the host's.
  await raw.send(
    ethernet(B_MAC, RAW_MAC, 0x0800, ipv4("192.0.2.9", "192.0.2.1", 6, tcp(1234, 80, 1, 0, SYN))),
  );
  await raw.send(
    ethernet(
      BROADCAST,
      RAW_MAC,
      0x0800,
      ipv4("192.0.2.9", "192.0.2.1", 6, tcp(1235, 80, 1, 0, SYN)),
    ),
  );
  await settle();
  assert.equal(calls, 0);
  // Addressed to the host, the same SYN reaches the listener.
  await raw.send(
    ethernet(A_MAC, RAW_MAC, 0x0800, ipv4("192.0.2.9", "192.0.2.1", 6, tcp(1236, 80, 1, 0, SYN))),
  );
  await settle();
  assert.equal(calls, 1);
});

test("forgets a peer and resets its flows when the peer's port closes", async () => {
  using lan = ethernetNetwork();
  using a = ipv4Host(lan, "192.0.2.10/24");
  const b = ipv4Host(lan, "192.0.2.20/24");
  const sessions: AbortSignal[] = [];
  b.listenTcp(9, async (session) => {
    sessions.push(session.signal);
    await session.readable.pipeTo(session.writable).catch(() => {});
  });
  const connection = await a.connect(b.address, { port: 9 });
  const reader = connection.readable.getReader();
  const read = reader.read();
  b.close();
  await assert.rejects(read);
  assert.equal(sessions[0]!.aborted, true);
  // A replacement at the same address on another port is reached afresh.
  using c = ipv4Host(lan, "192.0.2.20/24");
  using _ = c.listenTcp(9, async (session) => {
    await session.writable.getWriter().close();
  });
  const again = await a.connect("192.0.2.20", { port: 9 });
  assert.equal(await new Response(again.readable).text(), "");
});

test("fragments and reassembles large UDP datagrams", async () => {
  using lan = ethernetNetwork();
  using a = ipv4Host(lan, "192.0.2.10/24");
  using b = ipv4Host(lan, "192.0.2.20/24");
  const received = Promise.withResolvers<Uint8Array>();
  using _ = b.bindUdp(5000, (datagram) => received.resolve(datagram.data));
  const connection = await a.connect(b.address, { port: 5000, transport: "udp" });
  const payload = crypto.getRandomValues(new Uint8Array(30_000));
  await connection.writable.getWriter().write(payload);
  assert.deepEqual(await received.promise, payload);
});

test("closing the host releases its port and refuses further use", async () => {
  using lan = ethernetNetwork();
  const host = ipv4Host(lan, "192.0.2.1/24", { macAddress: A_MAC });
  const raw = rawPort(lan);
  host.close();
  host.close();
  await raw.send(arp_request(RAW_MAC, [192, 0, 2, 9], [192, 0, 2, 1]));
  await raw.send(
    ethernet(
      A_MAC,
      RAW_MAC,
      0x0800,
      ipv4("192.0.2.9", "192.0.2.1", 17, udp(1, 2, new Uint8Array())),
    ),
  );
  await settle();
  assert.equal(raw.frames.length, 0);
  await assert.rejects(host.connect("192.0.2.9", { port: 1 }), /closed/);
  assert.throws(() => host.listenTcp(1, () => {}), /closed/);
});

test("closing an old binding again leaves a new binding of the same handler intact", () => {
  using lan = ethernetNetwork();
  using host = ipv4Host(lan, "192.0.2.1/24");
  const handle = () => {};
  for (const bind of [
    () => host.listenTcp(8080, handle),
    () => host.bindUdp(8080, handle),
    () => host.forwardTcp(handle),
    () => host.forwardUdp(handle),
  ]) {
    using old = bind();
    old.close();
    using current = bind();
    old.close();
    assert.throws(bind, /already/);
  }
});
