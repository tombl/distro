// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import {
  type EthernetNetwork,
  guest_receivers,
  large_receivers,
} from "../../src/internal/ethernet.ts";
import type { TestGuest } from "./fixture.ts";
import { collect, connect_with_retry, pattern_bytes } from "./helpers.ts";
import { network_test_case } from "./network-fixture.ts";

const LENGTH = 1024 * 1024;
let largest_sent = 0;
let received: number[] = [];

/** Records frame sizes on either side of the switch. */
function observe(lan: EthernetNetwork): EthernetNetwork {
  return {
    ...lan,
    addPort(receive) {
      const observed: typeof receive = (...args) => {
        received.push(args[0].byteLength);
        return receive(...args);
      };
      if (large_receivers.has(receive)) large_receivers.add(observed);
      if (guest_receivers.has(receive)) guest_receivers.add(observed);
      const port = lan.addPort(observed);
      return {
        ...port,
        sendLarge(frame, segment_size) {
          largest_sent = Math.max(largest_sent, frame.byteLength);
          return port.sendLarge!(frame, segment_size);
        },
      };
    },
  };
}

function reset() {
  largest_sent = 0;
  received = [];
}

async function checksum_errors(guest: TestGuest, protocol: string) {
  const table = await guest.fs.readTextFile("/proc/net/snmp");
  const [names, values] = table
    .split("\n")
    .filter((line) => line.startsWith(`${protocol}:`))
    .map((line) => line.split(" "));
  return Number(values![names!.indexOf("InCsumErrors")]);
}

network_test_case(
  "segmentation offload",
  async (t, fixture) => {
    const guest = await fixture.spawn();

    await t.test("hands a guest's bulk output to the host in large frames", async () => {
      const server = await guest.spawn([
        "/tmp/network-test",
        "listen",
        "tcp",
        "12020",
        String(LENGTH),
      ]);
      reset();
      const connection = await connect_with_retry(() =>
        fixture.router.connect(guest.address, { port: 12020 }),
      );
      assert.deepEqual(await collect(connection.readable), pattern_bytes(LENGTH));
      connection.close();
      assert.equal((await server.status).code, 0);
      assert.ok(largest_sent > 1514, `the largest frame held ${largest_sent} bytes`);
      // Both directions together. Ordinary frames take over 700 each way.
      assert.ok(received.length < 700, `the transfer took ${received.length} frames`);
    });

    await t.test("hands host TCP output to Linux in large frames", async () => {
      const server = await guest.spawn([
        "/tmp/network-test",
        "receive",
        "tcp",
        "12023",
        String(LENGTH),
        "1",
      ]);
      reset();
      const connection = await connect_with_retry(() =>
        fixture.router.connect(guest.address, { port: 12023 }),
      );
      const writer = connection.writable.getWriter();
      await writer.write(pattern_bytes(LENGTH));
      await writer.close();
      assert.equal((await server.status).code, 0);
      assert.ok(Math.max(...received) > 1514);
      assert.ok(received.length < 700, `the transfer took ${received.length} frames`);
      assert.equal(await checksum_errors(guest, "Tcp"), 0);
    });

    await t.test("gives another guest ordinary frames with valid checksums", async () => {
      const second = await fixture.spawn();
      await guest.fs.writeFile("/tmp/bulk", pattern_bytes(LENGTH));
      await second.fs.writeFile("/tmp/expected", pattern_bytes(LENGTH));
      const receiver = await second.spawn([
        "sh",
        "-c",
        "timeout 20 nc -l -p 12021 </dev/null | cmp - /tmp/expected",
      ]);
      reset();
      const sender = await guest.run([
        "sh",
        "-c",
        `until timeout 20 nc ${second.address} 12021 </tmp/bulk; do sleep 0.1; done`,
      ]);
      assert.equal(sender.status.code, 0);
      assert.equal((await receiver.status).code, 0);
      assert.ok(largest_sent > 1514, `the largest frame held ${largest_sent} bytes`);
      assert.ok(Math.max(...received) <= 1514, "a guest received an oversized frame");
      assert.equal(await checksum_errors(second, "Tcp"), 0);
    });

    await t.test("finishes the checksums of small packets", async () => {
      const second = await fixture.spawn();
      const server = await second.spawn(["/tmp/network-test", "listen", "udp", "12022"]);
      const reply = await guest.run([
        "sh",
        "-c",
        `for i in 1 2 3 4 5; do timeout 1 /tmp/network-test connect-udp ${second.address} 12022 datagram && break; done`,
      ]);
      assert.equal(new TextDecoder().decode(reply.stdout), "datagram");
      assert.equal((await server.status).code, 0);
      assert.equal(await checksum_errors(second, "Udp"), 0);
      assert.equal(await checksum_errors(guest, "Udp"), 0);
    });
  },
  observe,
);
