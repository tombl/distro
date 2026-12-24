// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { bootMachine } from "../../src/machine/index.ts";
import { networkDevice, type NetworkDevice } from "../../src/devices/net.ts";
import { ethernetNetwork } from "../../src/network/ethernet.ts";
import type { MacAddress } from "../../src/internal/ethernet.ts";
import { attach_devices, close_device, queue_layout } from "./virtio-fixture.ts";

const BROADCAST: MacAddress = [0xff, 0xff, 0xff, 0xff, 0xff, 0xff];
const VIRTIO_NET_HEADER = 12;
const AVAIL = 1 << 7;
const WRITE = 1 << 1;
const TX_RING = 0x800;
const TX_BUFFER = 0x900;
const RX_RING = 0;
const RX_BUFFER = 0x1000;

function frame(destination: MacAddress, source: MacAddress, payload: number) {
  return Uint8Array.from([...destination, ...source, 0x88, 0xb5, payload]);
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 1));
async function until(condition: () => boolean) {
  for (let i = 0; i < 100 && !condition(); i++) await tick();
  assert.ok(condition(), "condition not reached");
}

/** Drives one NIC's virtqueues from the guest's side. */
function guest(device: NetworkDevice) {
  const memory = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
  let interrupts = 0;
  const imports = attach_devices({
    memory,
    devices: [device],
    trigger_irq() {
      interrupts += 1;
    },
    on_error(error) {
      throw error;
    },
  });
  const descriptor = (ring: number, address: number, length: number, flags: number) => {
    const view = new DataView(memory.buffer, ring, 16);
    view.setBigUint64(0, BigInt(address), true);
    view.setUint32(8, length, true);
    view.setUint16(12, 0, true);
    view.setUint16(14, flags, true);
  };
  return {
    get interrupts() {
      return interrupts;
    },
    /** Posts one receive buffer. */
    listen() {
      descriptor(RX_RING, RX_BUFFER, 128, AVAIL | WRITE);
      imports.enable_vring(0, 0, 1, RX_RING, 1);
      imports.notify(0, 0);
    },
    /** The frame in the receive buffer, if one arrived. */
    received(length: number) {
      const bytes = new Uint8Array(memory.buffer, RX_BUFFER + VIRTIO_NET_HEADER, length);
      return bytes.every((byte) => byte === 0) ? undefined : [...bytes];
    },
    transmit(bytes: Uint8Array, header: readonly number[] = []) {
      const buffer = new Uint8Array(memory.buffer, TX_BUFFER, VIRTIO_NET_HEADER + bytes.byteLength);
      buffer.set(header);
      buffer.set(bytes, VIRTIO_NET_HEADER);
      descriptor(TX_RING, TX_BUFFER, VIRTIO_NET_HEADER + bytes.byteLength, AVAIL);
      imports.enable_vring(0, 1, 1, TX_RING, 2);
      imports.notify(0, 1);
    },
  };
}

test("a NIC exposes its MAC address as virtio-net config", async () => {
  using lan = ethernetNetwork();
  const device = networkDevice(lan, { macAddress: [0x02, 0xaa, 0, 0, 0, 7] });
  assert.equal(device.virtio.id, 1);
  assert.deepEqual(device.macAddress, [0x02, 0xaa, 0, 0, 0, 7]);
  assert.equal("args" in device, false);
  await close_device(device);
});

test("a random MAC address is unicast and locally administered", async () => {
  using lan = ethernetNetwork();
  for (let i = 0; i < 32; i++) {
    const device = networkDevice(lan);
    assert.equal(device.macAddress.length, 6);
    assert.equal(device.macAddress[0]! & 0x03, 0x02);
    await close_device(device);
  }
});

test("only dhcp: true asks the kernel to configure the NIC", async () => {
  using lan = ethernetNetwork();
  const dhcp = networkDevice(lan, { dhcp: true });
  const off = networkDevice(lan, { dhcp: false });
  assert.deepEqual(dhcp.args, ["ip=dhcp"]);
  assert.equal(off.args, undefined);
  await close_device(dhcp);
  await close_device(off);
});

test("invalid MAC addresses are rejected", () => {
  using lan = ethernetNetwork();
  for (const macAddress of [
    [2, 0, 0, 0, 0],
    [2, 0, 0, 0, 0, 256],
    [2, 0, 0, 0, 0, -1],
    [2, 0, 0, 0, 0, 1.5],
  ]) {
    assert.throws(
      () => networkDevice(lan, { macAddress: macAddress as unknown as MacAddress }),
      /invalid MAC address/,
    );
  }
});

test("raw Ethernet frames pass between a host port and a NIC unchanged", async () => {
  using lan = ethernetNetwork();
  const nic: MacAddress = [2, 0, 0, 0, 0, 1];
  const host: MacAddress = [2, 0, 0, 0, 0, 0x10];
  const device = networkDevice(lan, { macAddress: nic });
  const from_guest: number[][] = [];
  const port = lan.addPort((bytes) => void from_guest.push([...bytes]));
  const side = guest(device);

  const outbound = frame(BROADCAST, nic, 0x41);
  side.transmit(outbound);
  await until(() => from_guest.length === 1);
  assert.deepEqual(from_guest[0], [...outbound]);

  side.listen();
  const inbound = frame(nic, host, 0x42);
  await port.send(inbound);
  assert.deepEqual(side.received(inbound.byteLength), [...inbound]);

  port.close();
  await close_device(device);
});

test("a merged receive waits for enough buffers and publishes the head last", async () => {
  using lan = ethernetNetwork();
  const device = networkDevice(lan);
  const memory = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
  const completions: number[][] = [];
  const transport = device.virtio.attach({
    memory,
    trigger_irq() {},
    on_error(error) {
      throw error;
    },
    publish_completion(_vq, _irq, completion) {
      completions.push([completion.id, completion.written]);
    },
  });
  const view = new DataView(memory.buffer);
  function post(i: number) {
    const offset = RX_RING + 16 * i;
    view.setBigUint64(offset, BigInt(RX_BUFFER + 20 * i), true);
    view.setUint32(offset + 8, 20, true);
    view.setUint16(offset + 12, i, true);
    view.setUint16(offset + 14, AVAIL | WRITE, true);
    transport.notify(0);
  }
  transport.enable_queue(0, queue_layout(memory, 2, RX_RING), 1);
  post(0);
  const bytes = frame(device.macAddress, [2, 0, 0, 0, 0, 9], 42);
  await lan.addPort(() => {}).send(bytes);
  await tick();
  assert.equal(completions.length, 0);
  post(1);
  await until(() => completions.length === 2);
  assert.deepEqual(completions, [
    [1, 7],
    [0, 20],
  ]);
  assert.equal(view.getUint16(RX_BUFFER + 10, true), 2);
  assert.deepEqual(
    [...new Uint8Array(memory.buffer, RX_BUFFER + VIRTIO_NET_HEADER, bytes.length)],
    [...bytes],
  );
  await close_device(device);
});

test("NICs on one network reach each other, and only their own network", async () => {
  using lan = ethernetNetwork();
  using other = ethernetNetwork();
  const a_mac: MacAddress = [2, 0, 0, 0, 0, 1];
  const b_mac: MacAddress = [2, 0, 0, 0, 0, 2];
  const a = guest(networkDevice(lan, { macAddress: a_mac }));
  const b_device = networkDevice(lan, { macAddress: b_mac });
  const b = guest(b_device);
  const c_device = networkDevice(other, { macAddress: [2, 0, 0, 0, 0, 3] });
  const c = guest(c_device);
  b.listen();
  c.listen();

  const hello = frame(BROADCAST, a_mac, 0x51);
  a.transmit(hello);
  await until(() => b.received(hello.byteLength) !== undefined);
  assert.deepEqual(b.received(hello.byteLength), [...hello]);
  await tick();
  assert.equal(c.received(hello.byteLength), undefined);

  // B's reply is unicast to the address the switch learned from A.
  a.listen();
  const reply = frame(a_mac, b_mac, 0x52);
  b.transmit(reply);
  await until(() => a.received(reply.byteLength) !== undefined);
  assert.deepEqual(a.received(reply.byteLength), [...reply]);

  await close_device(b_device);
  await close_device(c_device);
});

test("an offline NIC transmits into an empty network without stalling", async () => {
  using lan = ethernetNetwork();
  const mac: MacAddress = [2, 0, 0, 0, 0, 1];
  const device = networkDevice(lan, { macAddress: mac });
  const side = guest(device);
  side.transmit(frame(BROADCAST, mac, 1));
  await until(() => side.interrupts > 0);
  await close_device(device);
});

test("a NIC on a closed network stays usable and silent", async () => {
  const lan = ethernetNetwork();
  const mac: MacAddress = [2, 0, 0, 0, 0, 1];
  const device = networkDevice(lan, { macAddress: mac });
  lan.close();
  const side = guest(device);
  side.listen();
  side.transmit(frame(BROADCAST, mac, 1));
  await until(() => side.interrupts > 0);
  assert.equal(side.received(15), undefined);
  await close_device(device);
});

test("a failed boot closes its NIC", async () => {
  using lan = ethernetNetwork();
  const device = networkDevice(lan, { macAddress: [2, 0, 0, 0, 0, 1] });
  await assert.rejects(bootMachine({ cpus: 0, devices: [device] }), /cpus/);
  await device.virtio.closed;
});

test("a NIC finishes the checksum of a frame that needs one", async () => {
  using lan = ethernetNetwork();
  const nic: MacAddress = [2, 0, 0, 0, 0, 1];
  const device = networkDevice(lan, { macAddress: nic });
  const from_guest: Uint8Array[] = [];
  lan.addPort((bytes) => void from_guest.push(bytes));
  const side = guest(device);

  // The sum starts at byte 14 and its field is 2 bytes further on.
  const needs_checksum = [1, 0, 0, 0, 0, 0, 14, 0, 2, 0];
  const covered = Uint8Array.from([0x12, 0x34, 0x00, 0x07, 0x56]);
  side.transmit(Uint8Array.from([...BROADCAST, ...nic, 0x88, 0xb5, ...covered]), needs_checksum);
  await until(() => from_guest.length === 1);
  const sum = ~(0x1234 + 0x0007 + 0x5600) & 0xffff;
  assert.deepEqual([...from_guest[0]!.subarray(14)], [0x12, 0x34, sum >>> 8, sum & 0xff, 0x56]);
  await close_device(device);
});

test("a NIC cuts large frames itself on a network that cannot", async () => {
  using lan = ethernetNetwork();
  const nic: MacAddress = [2, 0, 0, 0, 0, 1];
  // A network written before large frames, or a wrapper that only knows `send`.
  const plain = {
    ...lan,
    addPort(receive: Parameters<typeof lan.addPort>[0]) {
      const { send, close } = lan.addPort(receive);
      return { send, close };
    },
  };
  const device = networkDevice(plain, { macAddress: nic });
  const from_guest: Uint8Array[] = [];
  lan.addPort((bytes) => void from_guest.push(bytes));
  const side = guest(device);

  const ip = [0x45, 0, 0, 240, 0, 0, 0x40, 0, 64, 6, 0, 0, 192, 0, 2, 2, 192, 0, 2, 1];
  const tcp = [0, 80, 15, 160, 0, 0, 0, 1, 0, 0, 0, 1, 0x50, 0x10, 255, 255, 0, 0, 0, 0];
  const data = Array.from({ length: 200 }, (_, index) => index);
  const segments_of_120 = [1, 1, 54, 0, 120, 0, 34, 0, 16, 0];
  side.transmit(
    Uint8Array.from([...BROADCAST, ...nic, 8, 0, ...ip, ...tcp, ...data]),
    segments_of_120,
  );
  await until(() => from_guest.length === 2);
  assert.deepEqual(
    from_guest.flatMap((frame) => [...frame.subarray(54)]),
    data,
  );
  await close_device(device);
});

test("a NIC drops a frame too long for the guest's buffers, and takes the next", async () => {
  using lan = ethernetNetwork();
  const nic: MacAddress = [2, 0, 0, 0, 0, 1];
  const host: MacAddress = [2, 0, 0, 0, 0, 0x10];
  const device = networkDevice(lan, { macAddress: nic });
  const port = lan.addPort(() => {});
  const side = guest(device);
  // Teaches the switch where the NIC is, so that the frames below are unicast.
  side.transmit(frame(BROADCAST, nic, 0));
  await until(() => side.interrupts > 0);

  side.listen();
  await port.send(Uint8Array.from([...frame(nic, host, 1), ...new Uint8Array(4000)]));
  const next = frame(nic, host, 0x42);
  await port.send(next);
  assert.deepEqual(side.received(next.byteLength), [...next]);

  port.close();
  await close_device(device);
});

test("a guest that never stops sending leaves the host its event loop", async () => {
  using lan = ethernetNetwork();
  const nic: MacAddress = [2, 0, 0, 0, 0, 1];
  const device = networkDevice(lan, { macAddress: nic });
  const memory = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
  const imports = attach_devices({
    memory,
    devices: [device],
    trigger_irq() {},
    on_error(error) {
      throw error;
    },
  });
  const bytes = Uint8Array.from([
    ...new Uint8Array(VIRTIO_NET_HEADER),
    ...frame(BROADCAST, nic, 1),
  ]);
  new Uint8Array(memory.buffer).set(bytes, TX_BUFFER);
  const view = new DataView(memory.buffer);
  // Each frame that arrives puts the next one in the other half of the ring.
  let sent = 0;
  const send = () => {
    const at = TX_RING + (sent % 2) * 16;
    view.setBigUint64(at, BigInt(TX_BUFFER), true);
    view.setUint32(at + 8, bytes.byteLength, true);
    view.setUint16(at + 14, Math.floor(sent / 2) % 2 === 0 ? AVAIL : 1 << 15, true);
    sent += 1;
  };
  const deadline = performance.now() + 2000;
  let ticked = false;
  lan.addPort(() => {
    if (!ticked && performance.now() < deadline) send();
  });
  setTimeout(() => (ticked = true), 1);
  send();
  imports.enable_vring(0, 1, 2, TX_RING, 2);
  imports.notify(0, 1);
  await until(() => ticked);
  assert.ok(performance.now() < deadline, "the timer waited for the guest to stop");
  await close_device(device);
});
