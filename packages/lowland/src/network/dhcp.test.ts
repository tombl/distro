// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { boot_system } from "../../test/guest.ts";
import { ethernetDevice, ethernetNetwork } from "../machine/index.ts";

const router = [192, 0, 2, 1];
const guest_address = [192, 0, 2, 2];

// Offsets into an Ethernet frame with an IPv4 header without options.
const UDP = 34;
const BOOTP = UDP + 8;
const OPTIONS = BOOTP + 240;

/**
 * Answers a DHCP request with its own frame, still broadcast. Linux puts the
 * message type first in the options, and leaves out the UDP checksum.
 */
function dhcp_reply(request: Uint8Array) {
  const discover = request[OPTIONS + 2] === 1;
  const reply = request.slice();
  reply.set([2, 0, 0, 0, 0, 1], 6); // source MAC address
  reply.set([0, 67, 0, 68], UDP); // ports
  reply[BOOTP] = 2; // a reply
  reply.set(guest_address, BOOTP + 16);
  reply.set(
    [
      [53, 1, discover ? 2 : 5], // an offer, or an acknowledgement
      [54, 4, ...router], // server
      [1, 4, 255, 255, 255, 0], // subnet mask
      [3, 4, ...router], // gateway
      [6, 4, 192, 0, 2, 53], // DNS server
      [255],
    ].flat(),
    OPTIONS,
  );
  return reply;
}

test("the kernel gets its address by DHCP", async () => {
  const lan = ethernetNetwork();
  const server = lan.addPort((frame) => {
    const is_dhcp = frame[12] === 8 && frame[13] === 0 && frame[23] === 17 && frame[UDP + 3] === 67;
    if (is_dhcp) void server.send(dhcp_reply(frame));
  });
  const { machine, guest } = await boot_system([
    { configure: ({ args }) => args.add("ip=dhcp") },
    ethernetDevice(lan),
  ]);
  const { stdout } = await guest.run([
    "sh",
    "-c",
    "ip address show eth0; ip route; cat /proc/net/pnp",
  ]);
  machine.close();
  await machine.closed;
  const output = new TextDecoder().decode(stdout);
  assert.match(output, /inet 192\.0\.2\.2\/24 /);
  assert.match(output, /^default via 192\.0\.2\.1 dev eth0/m);
  assert.match(output, /^nameserver 192\.0\.2\.53$/m);
});
