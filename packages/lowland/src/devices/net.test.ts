// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { setTimeout } from "node:timers/promises";
import test from "node:test";
import { boot_system } from "../../test/guest.ts";
import { ethernetDevice, ethernetNetwork } from "../machine/index.ts";

const guest_mac = [2, 0, 0, 0, 0, 1] as const;
const broadcast = [255, 255, 255, 255, 255, 255];

/** A frame of a protocol that Linux counts and then ignores. */
function frame(to: readonly number[], from: readonly number[]) {
  const bytes = new Uint8Array(60);
  bytes.set([...to, ...from, 0x88, 0xb5]);
  return bytes;
}

test("a full network interface holds its senders, and closes regardless", async () => {
  const network = ethernetNetwork();
  const { machine, guest } = await boot_system([
    ethernetDevice(network, { macAddress: [...guest_mac] }),
  ]);
  const run = async (script: string) => {
    const { stdout } = await guest.run(["sh", "-c", script]);
    return new TextDecoder().decode(stdout);
  };
  const ping = "arp -s 10.0.0.9 02:00:00:00:00:09; ping -c1 -W1 10.0.0.9";
  const received = "cat /sys/class/net/eth0/statistics/rx_packets";
  // The ping teaches the switch the guest's address. While the interface is
  // down, the guest takes no frames.
  await run(`ip addr add 10.0.0.1/24 dev eth0; ip link set eth0 up
    ${ping}; ip link set eth0 down`);
  const before = Number(await run(received));

  const count = 1000;
  let sent = 0;
  const sender = network.addPort(() => {});
  const sending = (async () => {
    for (; sent < count; sent++) await sender.send(frame(guest_mac, [2, 0, 0, 0, 0, 8]));
  })();
  await setTimeout(100);
  assert.ok(sent < count, `the sender is held after ${sent} frames`);
  await run("ip link set eth0 up");
  await sending;
  while (Number(await run(received)) < before + count) await setTimeout(10);

  // The guest's next frame goes to a port that never finishes taking it.
  const taken = Promise.withResolvers<void>();
  const stalled = network.addPort(([to]) => {
    if (to === 2) taken.resolve();
    return new Promise<void>(() => {});
  });
  await stalled.send(frame(broadcast, [2, 0, 0, 0, 0, 9]));
  await run(ping);
  await taken.promise;
  // Linux resets the interface as its driver lets go, and waits for that.
  await run(`cd /sys/bus/virtio/drivers/virtio_net; nic=$(echo virtio*)
    echo $nic >unbind; echo $nic >bind`);
  assert.equal(await run("cat /sys/class/net/eth0/address"), "02:00:00:00:00:01\n");
  machine.close();
  await machine.closed;
});
