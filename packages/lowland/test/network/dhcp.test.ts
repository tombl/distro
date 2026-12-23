// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import type { MacAddress } from "../../src/internal/ethernet.ts";
import { dhcpServer } from "../../src/network/dhcp.ts";
import type { Binding, UdpDatagram } from "../../src/network/types.ts";

type Destination = Parameters<UdpDatagram["reply"]>[1];

interface Sent {
  data: Uint8Array;
  destination: Destination;
}

function fakeHost(address = "10.0.0.1", prefixLength = 24) {
  let handler: ((packet: UdpDatagram) => void | PromiseLike<void>) | undefined;
  const sent: Sent[] = [];
  let bound: number | undefined;
  const host = {
    address,
    prefixLength,
    bindUdp(port: number, receive: (packet: UdpDatagram) => void | PromiseLike<void>): Binding {
      bound = port;
      handler = receive;
      const close = () => {
        handler = undefined;
      };
      return { close, [Symbol.dispose]: close };
    },
  };
  return {
    host,
    sent,
    get bound() {
      return bound;
    },
    get open() {
      return handler !== undefined;
    },
    deliver(data: Uint8Array, macAddress: MacAddress, signal = new AbortController().signal) {
      assert.ok(handler, "nothing is bound");
      void handler({
        data,
        source: { hostname: "0.0.0.0", port: 68 },
        target: { hostname: "255.255.255.255", port: 67 },
        macAddress,
        signal,
        reply(data, destination) {
          sent.push({ data, destination });
          return Promise.resolve();
        },
      });
    },
  };
}

function ipv4(address: string) {
  return Uint8Array.from(address.split("."), Number);
}

function request(
  type: number,
  macAddress: MacAddress,
  {
    xid = 0x1234,
    requested,
    server,
    ciaddr,
  }: { xid?: number; requested?: string; server?: string; ciaddr?: string } = {},
) {
  const options = [53, 1, type];
  if (requested) options.push(50, 4, ...ipv4(requested));
  if (server) options.push(54, 4, ...ipv4(server));
  options.push(255);
  const data = new Uint8Array(240 + options.length);
  const view = new DataView(data.buffer);
  data.set([1, 1, 6, 0]);
  view.setUint32(4, xid);
  if (ciaddr) data.set(ipv4(ciaddr), 12);
  data.set(macAddress, 28);
  view.setUint32(236, 0x63825363);
  data.set(options, 240);
  return data;
}

function parse(data: Uint8Array) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  assert.equal(data[0], 2);
  assert.equal(view.getUint32(236), 0x63825363);
  const options = new Map<number, Uint8Array>();
  for (let offset = 240; data[offset] !== 255;) {
    const code = data[offset]!;
    const length = data[offset + 1]!;
    options.set(code, data.subarray(offset + 2, offset + 2 + length));
    offset += 2 + length;
  }
  return {
    xid: view.getUint32(4),
    yiaddr: [...data.subarray(16, 20)].join("."),
    chaddr: [...data.subarray(28, 34)],
    type: options.get(53)?.[0],
    options,
    address: (code: number) => {
      const value = options.get(code);
      return value && [...value].join(".");
    },
  };
}

const A: MacAddress = [0x02, 0, 0, 0, 0, 0x0a];
const B: MacAddress = [0x02, 0, 0, 0, 0, 0x0b];
const DISCOVER = 1;
const REQUEST = 3;
const DECLINE = 4;
const RELEASE = 7;

test("a client discovers, requests, and is acknowledged by broadcast", async () => {
  const net = fakeHost();
  using server = dhcpServer(net.host);
  assert.equal(net.bound, 67);
  assert.equal(server.lookup({ macAddress: A }), undefined);
  const address = server.addressOf({ macAddress: A });

  net.deliver(request(DISCOVER, A, { xid: 7 }), A);
  const offer = parse(net.sent[0]!.data);
  assert.equal(offer.type, 2);
  assert.equal(offer.xid, 7);
  assert.equal(offer.yiaddr, "10.0.0.2");
  assert.deepEqual(offer.chaddr, [...A]);
  assert.equal(offer.address(54), "10.0.0.1");
  assert.equal(offer.address(1), "255.255.255.0");
  assert.equal(offer.address(28), "10.0.0.255");
  assert.equal(new TextDecoder().decode(offer.options.get(12)), "lowland");
  assert.equal(offer.options.has(3), false, "no router by default");
  assert.equal(offer.options.has(6), false, "no name server by default");
  assert.deepEqual(net.sent[0]!.destination, {
    hostname: "255.255.255.255",
    port: 68,
    macAddress: [0xff, 0xff, 0xff, 0xff, 0xff, 0xff],
  });
  assert.equal(server.lookup({ macAddress: A }), undefined, "an offer is not a lease");

  net.deliver(request(REQUEST, A, { xid: 8, requested: "10.0.0.2", server: "10.0.0.1" }), A);
  const ack = parse(net.sent[1]!.data);
  assert.equal(ack.type, 5);
  assert.equal(ack.xid, 8);
  assert.equal(ack.yiaddr, "10.0.0.2");
  assert.equal(net.sent[1]!.destination?.hostname, "255.255.255.255");
  assert.equal(await address, "10.0.0.2");
  assert.equal(server.lookup({ macAddress: A }), "10.0.0.2");
  assert.equal(await server.addressOf({ macAddress: A }), "10.0.0.2");
});

test("options offer the router, name servers and hostname", () => {
  const net = fakeHost("192.168.4.1", 22);
  using _server = dhcpServer(net.host, {
    gateway: "192.168.4.1",
    dns: ["192.168.4.1", "192.168.4.53"],
    hostname: "guest",
  });
  net.deliver(request(DISCOVER, A), A);
  const offer = parse(net.sent[0]!.data);
  assert.equal(offer.yiaddr, "192.168.4.2");
  assert.equal(offer.address(1), "255.255.252.0");
  assert.equal(offer.address(28), "192.168.7.255");
  assert.equal(offer.address(3), "192.168.4.1");
  assert.deepEqual([...offer.options.get(6)!], [192, 168, 4, 1, 192, 168, 4, 53]);
  assert.equal(new TextDecoder().decode(offer.options.get(12)), "guest");
});

test("clients get the lowest free address, skipping reserved ones", () => {
  const net = fakeHost("10.0.0.2");
  using _server = dhcpServer(net.host, { gateway: "10.0.0.1", dns: ["10.0.0.3"] });
  net.deliver(request(DISCOVER, A), A);
  net.deliver(request(DISCOVER, B), B);
  assert.equal(parse(net.sent[0]!.data).yiaddr, "10.0.0.4");
  assert.equal(parse(net.sent[1]!.data).yiaddr, "10.0.0.5");
});

test("a pool limits the leased range and runs out quietly", () => {
  const net = fakeHost();
  using _server = dhcpServer(net.host, { pool: ["10.0.0.100", "10.0.0.100"] });
  net.deliver(request(DISCOVER, A), A);
  net.deliver(request(DISCOVER, B), B);
  assert.equal(net.sent.length, 1);
  assert.equal(parse(net.sent[0]!.data).yiaddr, "10.0.0.100");
  net.deliver(request(REQUEST, B, { requested: "10.0.0.100" }), B);
  assert.equal(parse(net.sent[1]!.data).type, 6, "another client's address is refused");
});

test("invalid configurations throw", () => {
  assert.throws(() => dhcpServer(fakeHost("10.0.0.1", 31).host), /no addresses/);
  assert.throws(() => dhcpServer(fakeHost().host, { pool: ["10.0.1.1", "10.0.1.9"] }), /pool/);
  assert.throws(() => dhcpServer(fakeHost().host, { pool: ["10.0.0.9", "10.0.0.1"] }), /pool/);
  assert.throws(() => dhcpServer(fakeHost().host, { gateway: "10.0.0" }), /invalid IPv4/);
});

test("repeated discovers and requests keep one address", async () => {
  const net = fakeHost();
  using server = dhcpServer(net.host);
  net.deliver(request(DISCOVER, A), A);
  net.deliver(request(DISCOVER, A), A);
  net.deliver(request(REQUEST, A, { requested: "10.0.0.2", server: "10.0.0.1" }), A);
  net.deliver(request(REQUEST, A, { requested: "10.0.0.2", server: "10.0.0.1" }), A);
  // A reboot that remembers its address, then a renewal by ciaddr.
  net.deliver(request(REQUEST, A, { requested: "10.0.0.2" }), A);
  net.deliver(request(REQUEST, A, { ciaddr: "10.0.0.2" }), A);
  net.deliver(request(DISCOVER, A), A);
  assert.deepEqual(
    net.sent.map(({ data }) => [parse(data).type, parse(data).yiaddr]),
    [
      [2, "10.0.0.2"],
      [2, "10.0.0.2"],
      [5, "10.0.0.2"],
      [5, "10.0.0.2"],
      [5, "10.0.0.2"],
      [5, "10.0.0.2"],
      [2, "10.0.0.2"],
    ],
  );
  assert.equal(await server.addressOf({ macAddress: A }), "10.0.0.2");
});

test("a request for a different address is refused", () => {
  const net = fakeHost();
  using server = dhcpServer(net.host);
  net.deliver(request(DISCOVER, A), A);
  net.deliver(request(REQUEST, A, { requested: "10.0.0.50", server: "10.0.0.1" }), A);
  const nak = parse(net.sent[1]!.data);
  assert.equal(nak.type, 6);
  assert.equal(nak.yiaddr, "0.0.0.0");
  assert.equal(nak.options.has(51), false);
  assert.equal(server.lookup({ macAddress: A }), undefined);
});

test("a free address can be requested without a discover", () => {
  const net = fakeHost();
  using server = dhcpServer(net.host);
  net.deliver(request(REQUEST, A, { requested: "10.0.0.40" }), A);
  assert.equal(parse(net.sent[0]!.data).type, 5);
  assert.equal(server.lookup({ macAddress: A }), "10.0.0.40");
});

test("choosing another server, declining, or releasing frees the address", () => {
  const net = fakeHost();
  using server = dhcpServer(net.host);
  net.deliver(request(DISCOVER, A), A);
  net.deliver(request(REQUEST, A, { requested: "10.0.0.2", server: "10.0.0.254" }), A);
  assert.equal(net.sent.length, 1, "no answer to a request for another server");
  net.deliver(request(DISCOVER, B), B);
  assert.equal(parse(net.sent[1]!.data).yiaddr, "10.0.0.2");

  net.deliver(request(REQUEST, B, { requested: "10.0.0.2", server: "10.0.0.1" }), B);
  net.deliver(request(RELEASE, B, { ciaddr: "10.0.0.2", server: "10.0.0.1" }), B);
  assert.equal(server.lookup({ macAddress: B }), undefined);

  net.deliver(request(DISCOVER, A), A);
  net.deliver(request(DECLINE, A, { requested: "10.0.0.2", server: "10.0.0.1" }), A);
  net.deliver(request(DISCOVER, B), B);
  assert.equal(parse(net.sent.at(-1)!.data).yiaddr, "10.0.0.2");
});

test("closing the client's port returns its address to the pool", () => {
  const net = fakeHost();
  using server = dhcpServer(net.host);
  const port = new AbortController();
  net.deliver(request(DISCOVER, A), A, port.signal);
  net.deliver(request(REQUEST, A, { requested: "10.0.0.2", server: "10.0.0.1" }), A, port.signal);
  assert.equal(server.lookup({ macAddress: A }), "10.0.0.2");

  net.deliver(request(DISCOVER, B), B);
  assert.equal(parse(net.sent.at(-1)!.data).yiaddr, "10.0.0.3");

  port.abort();
  assert.equal(server.lookup({ macAddress: A }), undefined);
  net.deliver(request(DISCOVER, A), A, port.signal);
  assert.equal(net.sent.length, 3, "a closed port is ignored");

  const other: MacAddress = [0x02, 0, 0, 0, 0, 0x0c];
  net.deliver(request(DISCOVER, other), other);
  assert.equal(parse(net.sent.at(-1)!.data).yiaddr, "10.0.0.2");
});

test("a client that moves to a new port keeps its address for that port's lifetime", () => {
  const net = fakeHost();
  using server = dhcpServer(net.host);
  const first = new AbortController();
  const second = new AbortController();
  net.deliver(request(REQUEST, A, { requested: "10.0.0.2" }), A, first.signal);
  net.deliver(request(REQUEST, A, { requested: "10.0.0.2" }), A, second.signal);
  first.abort();
  assert.equal(server.lookup({ macAddress: A }), "10.0.0.2");
  second.abort();
  assert.equal(server.lookup({ macAddress: A }), undefined);
});

test("malformed packets are ignored", () => {
  const net = fakeHost();
  using _server = dhcpServer(net.host);
  const valid = request(DISCOVER, A);
  const variants: Uint8Array[] = [
    new Uint8Array(),
    new Uint8Array(100),
    valid.subarray(0, 240),
    valid.subarray(0, valid.byteLength - 1), // no END
    Uint8Array.from(valid, (byte, index) => (index === 0 ? 2 : byte)), // a reply
    Uint8Array.from(valid, (byte, index) => (index === 2 ? 16 : byte)), // not Ethernet
    Uint8Array.from(valid, (byte, index) => (index === 236 ? 0 : byte)), // no cookie
    Uint8Array.from(valid, (byte, index) => (index === 241 ? 40 : byte)), // option overruns
    Uint8Array.from(valid, (byte, index) => (index === 241 ? 2 : byte)), // bad type length
  ];
  for (const data of variants) net.deliver(data, A);
  net.deliver(request(9, A), A); // an unknown message type
  assert.equal(net.sent.length, 0);
  net.deliver(valid, A);
  assert.equal(net.sent.length, 1);
});

test("a message full of repeated options does not hold up the host", () => {
  const net = fakeHost();
  using _server = dhcpServer(net.host);
  const discover = request(DISCOVER, A);
  const data = new Uint8Array(65_507);
  data.set(discover);
  // Fill the rest with one-byte options that all carry the same code.
  for (let offset = discover.byteLength - 1; offset < data.byteLength - 3; offset += 3) {
    data.set([12, 1, 0], offset);
  }
  data[data.byteLength - 1] = 255;
  const start = performance.now();
  net.deliver(data, A);
  // Joining the repeats took over 7 seconds. One pass takes about a millisecond.
  assert.ok(performance.now() - start < 1_000);
  assert.equal(parse(net.sent[0]!.data).type, 2);
});

test("addressOf honours its signal and close", async () => {
  const net = fakeHost();
  const server = dhcpServer(net.host);
  const controller = new AbortController();
  const aborted = server.addressOf({ macAddress: A }, { signal: controller.signal });
  controller.abort(new Error("gave up"));
  await assert.rejects(aborted, /gave up/);
  await assert.rejects(
    server.addressOf({ macAddress: A }, { signal: controller.signal }),
    /gave up/,
  );

  const pending = server.addressOf({ macAddress: B });
  server.close();
  await assert.rejects(pending, /closed/);
  await assert.rejects(server.addressOf({ macAddress: B }), /closed/);
  assert.equal(net.open, false);
  server.close();
});
