// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { large_receivers, type MacAddress } from "../../src/internal/ethernet.ts";
import { ethernetNetwork } from "../../src/network/ethernet.ts";
import { checksum } from "../../src/internal/checksum.ts";
import { tcp_segments } from "../../src/internal/offload.ts";
import { ACK, ethernet, FIN, ipv4, parse, tcp } from "./wire.ts";

const PSH = 0x08;
const CWR = 0x80;
const SENDER: MacAddress = [2, 0, 0, 0, 0, 1];
const RECIPIENT: MacAddress = [2, 0, 0, 0, 0, 2];

function large_frame(sequence: number, flags: number, payload: Uint8Array<ArrayBuffer>) {
  const segment = tcp(80, 4000, sequence, 77, flags, payload);
  // The guest leaves the sum of the pseudo-header here.
  segment.set([0xab, 0xcd], 16);
  return ethernet(RECIPIENT, SENDER, 0x0800, ipv4("192.0.2.2", "192.0.2.1", 6, segment));
}

function assert_checksums(frame: Uint8Array, ip = 14) {
  assert.equal(checksum(frame.subarray(ip, ip + 20)), 0, "bad IPv4 header checksum");
  const segment = frame.subarray(ip + 20);
  const { length } = segment;
  const pseudo = [...frame.subarray(ip + 12, ip + 20), 0, 6, length >>> 8, length & 0xff];
  assert.equal(checksum(Uint8Array.from(pseudo), segment), 0, "bad TCP checksum");
}

const payload = Uint8Array.from({ length: 2501 }, (_, index) => index % 251);

test("a large frame is cut into complete frames that carry the same data", () => {
  const frame = large_frame(0xfffffc00, ACK | PSH | FIN | CWR, payload);
  frame.set([0xff, 0xff], 14 + 4);
  const frames = [...tcp_segments(frame, 1000)];
  for (const part of frames) assert_checksums(part);
  const parsed = frames.map((part) => parse(part).tcp!);
  assert.deepEqual(
    parsed.map(({ sequence, flags }) => [sequence, flags]),
    [
      [0xfffffc00, ACK | CWR],
      [0xffffffe8, ACK],
      [0x000003d0, ACK | PSH | FIN],
    ],
  );
  assert.deepEqual(
    frames.map((part) => (part[18]! << 8) | part[19]!),
    [0xffff, 0, 1],
  );
  assert.deepEqual(
    parsed.map((part) => part.payload.byteLength),
    [1000, 1000, 501],
  );
  assert.deepEqual(Buffer.concat(parsed.map((part) => part.payload)), Buffer.from(payload));
});

test("a VLAN tag is kept on every frame", () => {
  const frame = large_frame(1, ACK, payload);
  const tagged = Uint8Array.from([...frame.subarray(0, 12), 0x81, 0, 0, 5, ...frame.subarray(12)]);
  const frames = [...tcp_segments(tagged, 1460)];
  assert.equal(frames.length, 2);
  for (const part of frames) {
    assert.deepEqual([...part.subarray(12, 18)], [0x81, 0, 0, 5, 8, 0]);
    assert_checksums(part, 18);
  }
});

test("only a port that asks for large frames receives one", async () => {
  using network = ethernetNetwork();
  const seen: Uint8Array[] = [];
  const sender = network.addPort(() => {});
  const frame = large_frame(1, ACK, payload);
  const take_large = (part: Uint8Array) => void seen.push(part);
  large_receivers.add(take_large);

  // An unknown recipient is flooded, so every port has to understand it.
  network.addPort(take_large);
  const ordinary = network.addPort((part) => void seen.push(part));
  await sender.sendLarge!(frame, 1460);
  assert.deepEqual(
    seen.map((part) => part.byteLength),
    [1514, 1514, 1095, 1095],
  );

  const reply = ethernet(SENDER, RECIPIENT, 0x0800, new Uint8Array(20));
  await ordinary.send(reply);
  seen.length = 0;
  await sender.sendLarge!(frame, 1460);
  assert.equal(seen.length, 2);
  for (const part of seen) assert_checksums(part);

  ordinary.close();
  const large = network.addPort(take_large);
  await large.send(reply);
  seen.length = 0;
  await sender.sendLarge!(frame, 1460);
  assert.deepEqual(seen, [frame]);
});
