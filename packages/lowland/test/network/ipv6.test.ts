// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { test } from "node:test";
import { checksum } from "../../src/internal/checksum.ts";
import type { EthernetNetwork, MacAddress } from "../../src/internal/ethernet.ts";
import { tcp_segments } from "../../src/internal/offload.ts";
import { ethernetNetwork } from "../../src/network/ethernet.ts";
import { ipv6Bytes, ipv6Number, ipv6String } from "../../src/network/inet.ts";
import { ipv6Host } from "../../src/network/ipv6.ts";
import { ethernet, ipv6, ipv6_checksum, ipv6_pseudo, settle, SYN, tcp, u16, udp } from "./wire.ts";

const A_MAC: MacAddress = [0x02, 0, 0, 0, 0, 0x0a];
const RAW_MAC: MacAddress = [0x02, 0, 0, 0, 0, 0xee];
const RAW = "fd00::ff:fe00:ee";
const RAW_LOCAL = "fe80::ff:fe00:ee";
const ROUTER_LOCAL = "fe80::ff:fe00:a";

const mac_of = (group: string) =>
  [0x33, 0x33, ...ipv6Bytes(group).slice(12)] as unknown as MacAddress;

function icmp6(source: string, destination: string, type: number, body: number[]) {
  const message = Uint8Array.from([type, 0, 0, 0, ...body]);
  message.set(ipv6_checksum(source, destination, 58, message), 2);
  return message;
}

/** A port that records the IPv6 packets which reach it, and checks ICMPv6 checksums. */
function raw_port(lan: EthernetNetwork) {
  const packets: ReturnType<typeof parse>[] = [];
  function parse(frame: Uint8Array) {
    assert.deepEqual([...frame.subarray(12, 15)], [0x86, 0xdd, 0x60]);
    const text = (start: number) =>
      ipv6String(BigInt(`0x${Buffer.from(frame.subarray(start, start + 16)).toString("hex")}`));
    const packet = {
      mac: [...frame.subarray(0, 6)],
      next: frame[20]!,
      hops: frame[21]!,
      source: text(22),
      destination: text(38),
      payload: frame.subarray(54, 54 + ((frame[18]! << 8) | frame[19]!)),
    };
    if (packet.next === 58) {
      const { source, destination, payload } = packet;
      assert.equal(checksum(ipv6_pseudo(source, destination, 58, payload.byteLength), payload), 0);
    }
    return packet;
  }
  const port = lan.addPort((frame) => void packets.push(parse(frame)));
  return {
    packets,
    async exchange(mac: MacAddress, packet: Uint8Array) {
      await port.send(ethernet(mac, RAW_MAC, 0x86dd, packet));
      await settle();
      return packets.splice(0);
    },
  };
}

test("addresses are parsed, and written in their shortest form", () => {
  assert.equal(ipv6Number("::1"), 1n);
  assert.equal(ipv6Number("::ffff:192.0.2.1"), 0xffff_c000_0201n);
  assert.equal(ipv6String(ipv6Number("2001:0DB8:0:0:1:0:0:1")), "2001:db8::1:0:0:1");
  for (const bad of ["", "1.2.3.4", "fe80::1%eth0", "::1]", "1::2::3", "12345::"])
    assert.throws(() => ipv6Number(bad), bad);
  using lan = ethernetNetwork();
  assert.throws(() => ipv6Host(lan, "fd00::1"), /invalid IPv6 CIDR/);
  assert.throws(() => ipv6Host(lan, "ff02::1/64"), /invalid IPv6 host address/);
  assert.throws(() => ipv6Host(lan, "fd00::1/48", { router: true }), /not a \/64/);
});

test("answers neighbour solicitations for its own addresses only", async () => {
  using lan = ethernetNetwork();
  using _host = ipv6Host(lan, "fd00::1/64", { macAddress: A_MAC });
  const raw = raw_port(lan);
  const ask = (source: string, target: string, option = [1, 1, ...RAW_MAC]) => {
    const group = `ff02::1:ff00:${target.at(-1)}`;
    const body = [0, 0, 0, 0, ...ipv6Bytes(target), ...option];
    return raw.exchange(mac_of(group), ipv6(source, group, 58, icmp6(source, group, 135, body)));
  };
  const [answer, ...rest] = await ask(RAW, "fd00::1");
  assert.equal(rest.length, 0);
  assert.deepEqual(
    [answer!.mac, answer!.source, answer!.destination, answer!.hops],
    [[...RAW_MAC], "fd00::1", RAW, 255],
  );
  // Solicited and override, the target, and the host's link address.
  assert.deepEqual(
    [...answer!.payload.subarray(4)],
    [0x60, 0, 0, 0, ...ipv6Bytes("fd00::1"), 2, 1, ...A_MAC],
  );
  assert.deepEqual(await ask(RAW, "fd00::2"), []);
  // Duplicate address detection has no address to answer to.
  const [conflict] = await ask("::", "fd00::1", []);
  assert.deepEqual([conflict!.destination, conflict!.payload[4]], ["ff02::1", 0x20]);
});

test("a router tells hosts their prefix and default route, when they ask and when it starts", async () => {
  using lan = ethernetNetwork();
  const raw = raw_port(lan);
  using router = ipv6Host(lan, "fd00::1/64", { macAddress: A_MAC, router: true });
  await settle();
  const [announced] = raw.packets.splice(0);
  const solicitation = icmp6(RAW_LOCAL, "ff02::2", 133, [0, 0, 0, 0]);
  const packet = ipv6(RAW_LOCAL, "ff02::2", 58, solicitation);
  const [asked] = await raw.exchange(mac_of("ff02::2"), packet);
  assert.deepEqual(asked, announced);
  assert.deepEqual(
    [asked!.mac, asked!.source, asked!.destination, asked!.hops],
    [mac_of("ff02::1"), ROUTER_LOCAL, "ff02::1", 255],
  );
  assert.equal(asked!.payload[0], 134);
  assert.deepEqual([...asked!.payload.subarray(6, 8)], [0xff, 0xff]);
  assert.deepEqual([...asked!.payload.subarray(16, 20)], [3, 4, 64, 0xc0]);
  assert.deepEqual([...asked!.payload.subarray(32, 48)], ipv6Bytes("fd00::"));
  assert.equal(router.addressOf({ macAddress: RAW_MAC }), RAW);
  // RFC 4861: one that a router forwarded came from another link.
  assert.deepEqual(
    await raw.exchange(mac_of("ff02::2"), ipv6(RAW_LOCAL, "ff02::2", 58, solicitation, 254)),
    [],
  );
});

test("answers pings at both of its addresses", async () => {
  using lan = ethernetNetwork();
  using _host = ipv6Host(lan, "fd00::1/64", { macAddress: A_MAC });
  const raw = raw_port(lan);
  for (const [from, to] of [
    [RAW, "fd00::1"],
    [RAW_LOCAL, ROUTER_LOCAL],
  ] as const) {
    const body = [0x12, 0x34, 0, 7, 1, 2, 3];
    const [reply] = await raw.exchange(A_MAC, ipv6(from, to, 58, icmp6(from, to, 128, body), 64));
    assert.deepEqual([reply!.source, reply!.destination, reply!.payload[0]], [to, from, 129]);
    assert.deepEqual([...reply!.payload.subarray(4)], body);
  }
  const corrupt = icmp6(RAW, "fd00::1", 128, [0, 0, 0, 0]);
  corrupt[2]! ^= 1;
  assert.deepEqual(await raw.exchange(A_MAC, ipv6(RAW, "fd00::1", 58, corrupt)), []);
});

test("hosts resolve each other and exchange TCP and fragmented UDP", async () => {
  using lan = ethernetNetwork();
  using a = ipv6Host(lan, "fd00::a/64");
  using b = ipv6Host(lan, "fd00::b/64");
  using _echo = b.listenTcp(7, (session) => session.readable.pipeTo(session.writable));
  using _udp = b.bindUdp(9, (packet) => packet.reply(packet.data));
  const data = crypto.getRandomValues(new Uint8Array(50_000));
  const connection = await a.connect(b.address, { port: 7 });
  assert.equal(connection.remoteAddr.hostname, "fd00::b");
  const [echoed] = await Promise.all([
    new Response(connection.readable).bytes(),
    new Blob([data]).stream().pipeTo(connection.writable),
  ]);
  assert.deepEqual(echoed, data);
  const flow = await a.connect(b.address, { port: 9, transport: "udp" });
  const datagram = data.slice(0, 9000);
  await flow.writable.getWriter().write(datagram);
  assert.deepEqual((await flow.readable.getReader().read()).value, datagram);
  await assert.rejects(a.connect("2001:db8::1", { port: 7 }), /is not on fd00::a\/64/);
});

test("forwards traffic for other networks, but not link-local traffic", async () => {
  using lan = ethernetNetwork();
  using router = ipv6Host(lan, "fd00::1/64", { macAddress: A_MAC, router: true });
  const targets: string[] = [];
  using _tcp = router.forwardTcp((session) => void targets.push(session.target.hostname));
  using _udp = router.forwardUdp((session) => void targets.push(session.target.hostname));
  const raw = raw_port(lan);
  await raw.exchange(A_MAC, ipv6(RAW, "2001:db8::1", 6, tcp(4000, 80, 1, 0, SYN), 64));
  await raw.exchange(A_MAC, ipv6(RAW, "2001:db8::2", 17, udp(4000, 53, new Uint8Array(4)), 64));
  // Behind a hop-by-hop header, which hosts have to skip.
  const options = Uint8Array.from([17, 0, 1, 4, 0, 0, 0, 0, ...udp(4001, 53, new Uint8Array(4))]);
  await raw.exchange(A_MAC, ipv6(RAW, "2001:db8::3", 0, options, 64));
  await raw.exchange(A_MAC, ipv6(RAW_LOCAL, "2001:db8::4", 6, tcp(4000, 80, 1, 0, SYN), 64));
  assert.deepEqual(targets, ["2001:db8::1", "2001:db8::2", "2001:db8::3"]);
});

test("a large frame is cut into complete IPv6 frames", () => {
  const payload = Uint8Array.from({ length: 2501 }, (_, index) => index % 251);
  const packet = ipv6(RAW, "fd00::1", 6, tcp(80, 4000, 5, 7, 0x18, payload), 64);
  const frames = [...tcp_segments(ethernet(A_MAC, RAW_MAC, 0x86dd, packet), 1000)];
  const parts = frames.map((frame) => {
    const segment = frame.subarray(54);
    assert.equal((frame[18]! << 8) | frame[19]!, segment.byteLength);
    assert.equal(checksum(ipv6_pseudo(RAW, "fd00::1", 6, segment.byteLength), segment), 0);
    return [new DataView(frame.buffer).getUint32(58), segment[13], segment.byteLength - 20];
  });
  assert.deepEqual(parts, [
    [5, 0x10, 1000],
    [1005, 0x10, 1000],
    [2005, 0x18, 501],
  ]);
  assert.deepEqual(Buffer.concat(frames.map((frame) => frame.subarray(74))), Buffer.from(payload));
});
