// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { test } from "node:test";
import type { MacAddress } from "../../src/internal/ethernet.ts";
import { ethernetNetwork } from "../../src/network/ethernet.ts";
import { checksum } from "../../src/internal/checksum.ts";
import { ipv4Host } from "../../src/network/ipv4.ts";
import { BROADCAST, ethernet, icmp, ipv4, parse, settle } from "./wire.ts";

const HOST_MAC: MacAddress = [0x02, 0, 0, 0, 0, 0x0a];
const GUEST_MAC: MacAddress = [0x02, 0, 0, 0, 0, 0xee];
const HOST = "192.0.2.1";
const GUEST = "192.0.2.9";

/** An identifier, a sequence number and `length` bytes of data. */
function echo(length: number) {
  return Uint8Array.from([0x12, 0x34, 0, 7, ...crypto.getRandomValues(new Uint8Array(length))]);
}

/** A host, and a port that keeps whole frames so that tests can check headers. */
function setup() {
  const lan = ethernetNetwork();
  ipv4Host(lan, `${HOST}/24`, { macAddress: HOST_MAC });
  const frames: Uint8Array[] = [];
  const port = lan.addPort((frame) => void frames.push(frame));
  return {
    frames,
    send: (packet: Uint8Array, mac = HOST_MAC) =>
      port.send(ethernet(mac, GUEST_MAC, 0x0800, packet)),
    [Symbol.dispose]: () => lan.close(),
  };
}

/** Checks each frame's headers and returns the ICMP message they carry. */
function message(frames: Uint8Array[]) {
  const parts = frames.map((frame) => {
    assert.equal(checksum(frame.subarray(14, 34)), 0);
    const { destination, source, ip } = parse(frame);
    assert.deepEqual([destination, source], [GUEST_MAC, HOST_MAC]);
    assert.deepEqual([ip!.source, ip!.destination, ip!.protocol], [HOST, GUEST, 1]);
    return ip!.payload;
  });
  const result = Uint8Array.from(parts.flatMap((part) => [...part]));
  assert.equal(checksum(result), 0);
  return result;
}

test("answers a ping with its identifier, sequence and data", async () => {
  using lan = setup();
  for (const length of [0, 56, 57]) {
    const body = echo(length);
    await lan.send(ipv4(GUEST, HOST, 1, icmp(8, 0, body)));
    await settle();
    assert.equal(lan.frames.length, 1);
    assert.deepEqual(message(lan.frames.splice(0)), icmp(0, 0, body));
  }
});

test("answers a fragmented ping with fragments", async () => {
  using lan = setup();
  const body = echo(4001);
  const request = icmp(8, 0, body);
  for (let offset = 0; offset < request.byteLength; offset += 1480) {
    const more = offset + 1480 < request.byteLength ? 0x2000 : 0;
    const fragment = request.subarray(offset, offset + 1480);
    await lan.send(ipv4(GUEST, HOST, 1, fragment, more | (offset / 8)));
  }
  await settle();
  assert.equal(lan.frames.length, 3);
  assert.ok(lan.frames.every((frame) => frame.byteLength <= 1514));
  assert.deepEqual(message(lan.frames), icmp(0, 0, body));
});

test("ignores every other ICMP message", async () => {
  using lan = setup();
  const body = echo(56);
  const request = icmp(8, 0, body);
  const corrupt = request.slice();
  corrupt[20]! ^= 1;
  await lan.send(ipv4(GUEST, HOST, 1, corrupt));
  await lan.send(ipv4(GUEST, HOST, 1, new Uint8Array()));
  await lan.send(ipv4(GUEST, HOST, 1, icmp(8, 0, body.subarray(0, 3))));
  await lan.send(ipv4(GUEST, HOST, 1, icmp(0, 0, body)));
  await lan.send(ipv4(GUEST, HOST, 1, icmp(13, 0, body)));
  await lan.send(ipv4(GUEST, HOST, 1, icmp(8, 1, body)));
  await lan.send(ipv4(GUEST, "192.0.2.255", 1, request), BROADCAST);
  await lan.send(ipv4(GUEST, "255.255.255.255", 1, request), BROADCAST);
  await lan.send(ipv4(GUEST, HOST, 1, request), BROADCAST);
  // Routed through the host, on and off its subnet.
  await lan.send(ipv4(GUEST, "192.0.2.77", 1, request));
  await lan.send(ipv4(GUEST, "198.51.100.1", 1, request));
  await settle();
  assert.equal(lan.frames.length, 0);
  // The same request, sent properly, does get a reply.
  await lan.send(ipv4(GUEST, HOST, 1, request));
  await settle();
  assert.equal(lan.frames.length, 1);
});

test("survives a reply that cannot be sent", async () => {
  using lan = ethernetNetwork();
  const host = ipv4Host(lan, `${HOST}/24`, { macAddress: HOST_MAC });
  const received: number[] = [];
  const port = lan.addPort((frame) => {
    received.push(frame.byteLength);
    // The rest of a fragmented reply then has no port to leave from.
    host.close();
    throw new Error("receiver failed");
  });
  // Node's test runner fails this test on an unhandled rejection.
  await port.send(
    ethernet(HOST_MAC, GUEST_MAC, 0x0800, ipv4(GUEST, HOST, 1, icmp(8, 0, echo(4000)))),
  );
  await settle();
  assert.equal(received.length, 1);
});
