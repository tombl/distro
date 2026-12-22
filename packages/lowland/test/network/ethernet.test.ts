// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { ethernetNetwork } from "../../src/network/ethernet.ts";
import type { MacAddress } from "../../src/internal/ethernet.ts";

const BROADCAST: MacAddress = [0xff, 0xff, 0xff, 0xff, 0xff, 0xff];
const mac = (last: number): MacAddress => [2, 0, 0, 0, 0, last];

function frame(destination: MacAddress, source: MacAddress, payload = 0) {
  return Uint8Array.from([...destination, ...source, 0x08, 0x00, payload]);
}

const settled_soon = (promise: Promise<unknown>) =>
  Promise.race([
    promise.then(() => true),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 20)),
  ]);

test("unknown destinations are flooded, then learned addresses are unicast", async () => {
  using network = ethernetNetwork();
  const seen: [string, number][] = [];
  const a = network.addPort((f) => void seen.push(["a", f[14]!]));
  const b = network.addPort((f) => void seen.push(["b", f[14]!]));
  network.addPort((f) => void seen.push(["c", f[14]!]));

  // Only the high bits differ. Truncating either key to 32 bits loses a port.
  const first: MacAddress = [0xfe, 0, 0x80, 0, 0, 1];
  const second: MacAddress = [0x02, 0, 0x80, 0, 0, 1];
  await a.send(frame(second, first, 1));
  assert.deepEqual(seen.sort(), [
    ["b", 1],
    ["c", 1],
  ]);

  seen.length = 0;
  await b.send(frame(first, second, 2));
  assert.deepEqual(seen, [["a", 2]]);

  seen.length = 0;
  await a.send(frame(second, first, 3));
  assert.deepEqual(seen, [["b", 3]]);
});

test("multicast is flooded even to a learned port, and nothing echoes back", async () => {
  using network = ethernetNetwork();
  const seen: string[] = [];
  const a = network.addPort(() => void seen.push("a"));
  const b = network.addPort(() => void seen.push("b"));
  network.addPort(() => void seen.push("c"));
  const multicast: MacAddress = [0x03, 0, 0, 0, 0, 2];
  await b.send(frame(BROADCAST, multicast));
  seen.length = 0;
  await a.send(frame(multicast, mac(1)));
  assert.deepEqual(seen, ["b", "c"]);

  // A frame for the sender's own address goes nowhere.
  seen.length = 0;
  await a.send(frame(mac(1), mac(1)));
  assert.deepEqual(seen, []);
});

test("receivers get a private copy of each frame", async () => {
  using network = ethernetNetwork();
  const received: Uint8Array[] = [];
  const a = network.addPort(() => {});
  network.addPort((f) => void received.push(f));
  const sent = frame(BROADCAST, mac(1), 7);
  await a.send(sent);
  sent[14] = 9;
  assert.equal(received[0]![14], 7);
});

test("a known unicast recipient applies backpressure to its sender", async () => {
  using network = ethernetNetwork();
  const gate = Promise.withResolvers<void>();
  const a = network.addPort(() => {});
  const b = network.addPort(() => gate.promise);
  await settled_soon(b.send(frame(BROADCAST, mac(2))));

  const held = a.send(frame(mac(2), mac(1)));
  assert.equal(await settled_soon(held), false);
  gate.resolve();
  assert.equal(await settled_soon(held), true);
});

test("a stalled or failed port drops only its own copy of a flood", async () => {
  using network = ethernetNetwork();
  const sender = network.addPort(() => {});
  network.addPort(() => new Promise<void>(() => {}));
  const failed = network.addPort(() => {
    throw new Error("bridge closed");
  });
  network.addPort(async () => {
    throw new Error("bridge rejected");
  });
  const received: Uint8Array[] = [];
  network.addPort((f) => void received.push(f));

  const broadcast = frame(BROADCAST, mac(2));
  assert.equal(await settled_soon(sender.send(broadcast)), true);
  assert.deepEqual(received, [broadcast]);

  // Known unicast still reports the one recipient's failure to its sender.
  await failed.send(frame(BROADCAST, mac(3)));
  await assert.rejects(sender.send(frame(mac(3), mac(2))), /bridge closed/);
});

test("each sending port has one source signal, aborted when it closes", async () => {
  using network = ethernetNetwork();
  const sources: AbortSignal[] = [];
  network.addPort((_, source) => void sources.push(source));
  const a = network.addPort(() => {});
  const b = network.addPort(() => {});

  await a.send(frame(BROADCAST, mac(1)));
  await a.send(frame(BROADCAST, mac(1)));
  await b.send(frame(BROADCAST, mac(2)));
  assert.equal(sources.length, 3);
  assert.equal(sources[0], sources[1]);
  assert.notEqual(sources[0], sources[2]);

  const order: string[] = [];
  sources[0]!.addEventListener("abort", () => order.push("aborted"));
  a.close();
  order.push("closed");
  assert.deepEqual(order, ["aborted", "closed"]);
  assert.equal(sources[2]!.aborted, false);
  await assert.rejects(a.send(frame(BROADCAST, mac(1))), /closed Ethernet port/);
});

test("a closed port's addresses are forgotten, so frames to them flood", async () => {
  using network = ethernetNetwork();
  const seen: string[] = [];
  const a = network.addPort(() => {});
  const b = network.addPort(() => void seen.push("b"));
  network.addPort(() => void seen.push("c"));
  await b.send(frame(BROADCAST, mac(2)));
  b.close();
  seen.length = 0;
  await a.send(frame(mac(2), mac(1)));
  assert.deepEqual(seen, ["c"]);
});

test("disposing the network aborts every source and drops traffic", async () => {
  let received = 0;
  const sources: AbortSignal[] = [];
  let sender;
  {
    using network = ethernetNetwork();
    sender = network.addPort((_, source) => void sources.push(source));
    const other = network.addPort((_, source) => {
      received += 1;
      sources.push(source);
    });
    await sender.send(frame(BROADCAST, mac(1)));
    await other.send(frame(BROADCAST, mac(2)));
    assert.equal(received, 1);
    assert.ok(sources.every((source) => !source.aborted));
  }
  assert.ok(sources.every((source) => source.aborted));
  await sender.send(frame(BROADCAST, mac(1)));
  assert.equal(received, 1);
});

test("a closed network adds no ports, and short frames are rejected", async () => {
  const network = ethernetNetwork();
  const port = network.addPort(() => {});
  await assert.rejects(port.send(new Uint8Array(13)), /shorter than its header/);
  network.close();
  network.close();
  assert.throws(() => network.addPort(() => {}), /closed Ethernet network/);
});
