// SPDX-License-Identifier: MIT

// Node's own resolver decodes the answers, so the server's encoding is not
// checked against itself.
import assert from "node:assert/strict";
import { createSocket } from "node:dgram";
import { promises as dns } from "node:dns";
import { once } from "node:events";
import { syncBuiltinESMExports } from "node:module";
import { createServer, type Socket } from "node:net";
import { Duplex } from "node:stream";
import { after, before, describe, it } from "node:test";
import { dnsServer, type DnsRecord, type DnsResolver } from "../../src/network/dns.ts";
import type { Binding, IPv4Host, TcpHandler, UdpDatagram } from "../../src/network/types.ts";
import { host_dns } from "../../src/node/nat.ts";

const ADDRESS = "127.0.0.1";

/** Runs a DNS server on real sockets, returning its address for `setServers`. */
async function serve(resolve: DnsResolver) {
  let on_datagram!: (packet: UdpDatagram) => void | PromiseLike<void>;
  let on_connection!: TcpHandler;
  const binding: Binding = { close() {}, [Symbol.dispose]() {} };
  const host: Pick<IPv4Host, "bindUdp" | "listenTcp"> = {
    bindUdp: (_port, handler) => ((on_datagram = handler), binding),
    listenTcp: (_port, handler) => ((on_connection = handler), binding),
  };
  dnsServer(host, resolve);

  let connections = 0;
  const sockets = new Set<Socket>();
  const tcp = createServer({ allowHalfOpen: true }, (socket) => {
    connections++;
    sockets.add(socket);
    socket.on("error", () => {});
    const { readable, writable } = Duplex.toWeb(socket);
    const session = {
      readable: readable as ReadableStream<Uint8Array>,
      writable: writable as WritableStream<Uint8Array>,
      target: { hostname: ADDRESS, port: 53 },
      signal: new AbortController().signal,
    };
    void Promise.resolve(on_connection(session)).catch(() => {});
  });
  tcp.listen(0, ADDRESS);
  await once(tcp, "listening");
  const { port } = tcp.address() as { port: number };
  const udp = createSocket("udp4");
  udp.on("message", (data, from) => {
    const source = { hostname: from.address, port: from.port };
    void on_datagram({
      data,
      source,
      target: { hostname: ADDRESS, port },
      macAddress: [2, 0, 0, 0, 0, 2],
      signal: new AbortController().signal,
      reply: async (answer) => udp.send(answer, from.port, from.address),
    });
  });
  udp.bind(port, ADDRESS);
  await once(udp, "listening");
  return {
    server: `${ADDRESS}:${port}`,
    connections: () => connections,
    close() {
      for (const socket of sockets) socket.destroy();
      tcp.close();
      udp.close();
    },
  };
}

const long_text = Array.from({ length: 12 }, (_, index) => `${index} ${"x".repeat(100)}`);
const zone: Record<string, readonly DnsRecord[]> = {
  "all.test": [
    { type: "A", data: "192.0.2.7" },
    { type: "A", data: "255.255.255.255" },
    { type: "AAAA", data: "2001:db8::7" },
    { type: "AAAA", data: "::1" },
    { type: "AAAA", data: "::ffff:192.0.2.1" },
    { type: "AAAA", data: "1:2:3:4:5:6:7:8" },
    { type: "CNAME", data: "alias.test" },
    { type: "NS", data: "ns1.test." },
    { type: "PTR", data: "host.test" },
    { type: "MX", data: { priority: 300, exchange: "mail.test" } },
    { type: "SRV", data: { priority: 1, weight: 2, port: 27017, name: "db.test" } },
    { type: "TXT", data: ["one", "", "two"] },
  ],
  "long.test": long_text.map((value) => ({ type: "TXT", data: [value] })),
  "ipv6.test": [{ type: "AAAA", data: "2001:db8::7" }],
};

function lookup(name: string) {
  if (name === "broken.test") throw new Error("broken");
  return zone[name];
}

function check_answers(start: () => Promise<Awaited<ReturnType<typeof serve>>>) {
  let running: Awaited<ReturnType<typeof serve>>;
  const resolver = new dns.Resolver({ timeout: 2000, tries: 1 });
  before(async () => {
    running = await start();
    resolver.setServers([running.server]);
  });
  after(() => running.close());

  it("carries every record type", async () => {
    const name = "all.test";
    assert.deepEqual(await resolver.resolve(name, "A"), ["192.0.2.7", "255.255.255.255"]);
    assert.deepEqual(await resolver.resolve(name, "AAAA"), [
      "2001:db8::7",
      "::1",
      "::ffff:192.0.2.1",
      "1:2:3:4:5:6:7:8",
    ]);
    assert.deepEqual(await resolver.resolve(name, "CNAME"), ["alias.test"]);
    assert.deepEqual(await resolver.resolve(name, "NS"), ["ns1.test"]);
    assert.deepEqual(await resolver.resolve(name, "PTR"), ["host.test"]);
    const [mx] = await resolver.resolve(name, "MX");
    assert.deepEqual([mx!.priority, mx!.exchange], [300, "mail.test"]);
    const [srv] = await resolver.resolve(name, "SRV");
    assert.deepEqual([srv!.priority, srv!.weight, srv!.port, srv!.name], [1, 2, 27017, "db.test"]);
    assert.deepEqual(await resolver.resolve(name, "TXT"), [["one", "", "two"]]);
  });

  it("tells missing names, missing records and failures apart", async () => {
    await assert.rejects(resolver.resolve("missing.test", "A"), { code: "ENOTFOUND" });
    await assert.rejects(resolver.resolve("missing.test", "MX"), { code: "ENOTFOUND" });
    await assert.rejects(resolver.resolve("ipv6.test", "A"), { code: "ENODATA" });
    await assert.rejects(resolver.resolve("broken.test", "A"), { code: "ESERVFAIL" });
  });

  it("answers over TCP when a UDP answer is truncated", async () => {
    const before = running.connections();
    const texts = await resolver.resolve("long.test", "TXT");
    assert.deepEqual(texts.flat(), long_text);
    assert(running.connections() > before);
  });
}

describe("dnsServer", () => check_answers(() => serve(lookup)));

describe("host DNS", () => {
  const servers = dns.getServers();
  let upstream: Awaited<ReturnType<typeof serve>>;
  /** Node replaces its functions here, which existing imports do not see by themselves. */
  function use(addresses: readonly string[]) {
    dns.setServers(addresses);
    syncBuiltinESMExports();
  }
  after(() => {
    use(servers);
    upstream.close();
  });
  check_answers(async () => {
    upstream = await serve(lookup);
    use([upstream.server]);
    return serve(host_dns);
  });
});
