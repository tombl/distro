// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { bootMachine } from "../../src/machine/index.ts";
import { consoleDevice, entropyDevice, networkDevice } from "../../src/devices/index.ts";
import { dhcpServer, ethernetNetwork, ipv4Host } from "../../src/network/index.ts";
import { lifecycle_assets } from "./assets.ts";

async function boot_network(selectInterface: boolean) {
  using lan = ethernetNetwork();
  using router = ipv4Host(lan, "192.0.2.1/24");
  using dhcp = dhcpServer(router, { gateway: router.address, dns: ["192.0.2.53"] });
  const nics = selectInterface
    ? [networkDevice(lan), networkDevice(lan)]
    : [networkDevice(lan, { dhcp: true })];
  const signal = AbortSignal.timeout(20000);
  let output = "";
  const decoder = new TextDecoder();
  const sink = () =>
    new WritableStream<Uint8Array>({
      write(chunk) {
        output += decoder.decode(chunk, { stream: true });
      },
    });

  await using machine = await bootMachine({
    args: ["lifecycle=network", ...(selectInterface ? ["ip=:::::eth1:dhcp"] : [])],
    cpus: 1,
    signal,
    bootConsole: sink(),
    devices: [
      lifecycle_assets.boot(),
      lifecycle_assets.root(),
      consoleDevice(null, sink()),
      entropyDevice(),
      ...nics,
    ],
  });
  const address = await Promise.race([
    ...nics.map((nic) => dhcp.addressOf(nic, { signal })),
    machine.exited.then(() => {
      throw new Error(output);
    }),
  ]);
  assert.equal(address, "192.0.2.2");
  assert.deepEqual(await machine.exited, { reason: "poweroff" }, output);
  for (const nic of nics) assert.equal(dhcp.lookup(nic), undefined);
  assert.match(output, /^lifecycle: network\r?$/m);
  assert.match(output, /^hostname: lowland\r?$/m);
  assert.match(output, /^#PROTO: DHCP\r?$/m);
  assert.match(output, /^nameserver 192\.0\.2\.53\r?$/m);
  return output;
}

test("Linux configures its network via DHCP before init, without the guest agent", async () => {
  const output = await boot_network(false);
  assert.match(output, /inet addr:192\.0\.2\.2 +Bcast:192\.0\.2\.255 +Mask:255\.255\.255\.0/);
  assert.match(output, /^0\.0\.0\.0 +192\.0\.2\.1 +0\.0\.0\.0 +UG .* eth0\r?$/m);
});

test("Linux can select one of two NICs with an explicit ip= argument", async () => {
  const output = await boot_network(true);
  assert.match(output, /^0\.0\.0\.0 +192\.0\.2\.1 +0\.0\.0\.0 +UG .* eth1\r?$/m);
  assert.doesNotMatch(output, /^0\.0\.0\.0 .* eth0\r?$/m);
});
