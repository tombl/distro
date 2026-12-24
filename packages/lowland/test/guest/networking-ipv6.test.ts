// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { networkDevice } from "../../src/devices/index.ts";
import { ethernetNetwork, ipv6Host } from "../../src/network/index.ts";
import { guest_test, type TestGuest } from "./fixture.ts";
import { collect, connect_with_retry } from "./helpers.ts";

const ROUTER = "fd00::1";

async function sh(guest: TestGuest, script: string) {
  const { status, stdout, stderr } = await guest.run(["sh", "-c", script]);
  const decoder = new TextDecoder();
  assert.ok(status.success, decoder.decode(stdout) + decoder.decode(stderr));
  return decoder.decode(stdout).trim();
}

/** Serves `name` on every address of `guest`, IPv4 and IPv6. */
async function serve(guest: TestGuest, name: string) {
  await guest.fs.mkdir("/tmp/www");
  await guest.fs.writeFile("/tmp/www/name", new TextEncoder().encode(name));
  return guest.spawn(["httpd", "-f", "-p", "8080", "-h", "/tmp/www"]);
}

guest_test("guests configure IPv6 and reach the host and each other", async (t, fixture) => {
  using lan = ethernetNetwork();
  using router = ipv6Host(lan, `${ROUTER}/64`, { router: true });
  using hello = router.listenTcp(80, async ({ writable }) => {
    const writer = writable.getWriter();
    await writer.write(new TextEncoder().encode("HTTP/1.0 200 OK\r\n\r\nhost"));
    await writer.close();
  });
  const nics = [networkDevice(lan), networkDevice(lan)] as const;
  const guests = await Promise.all(nics.map((nic) => fixture.spawn([nic])));
  const [first, second] = guests as [TestGuest, TestGuest];
  const addresses = nics.map((nic) => router.addressOf(nic));

  await t.test("each guest takes the address the router expects", async () => {
    for (const [index, guest] of guests.entries()) {
      const found = await sh(
        guest,
        `ip link set eth0 up
         for i in $(seq 100); do
           ip -6 addr show dev eth0 scope global | grep -v tentative | grep inet6 && break
           sleep 0.1
         done`,
      );
      assert.match(found, new RegExp(`inet6 ${addresses[index]}/64 `));
    }
  });

  await t.test("a guest reaches the host", async () => {
    assert.equal(await sh(first, `wget -qO- 'http://[${ROUTER}]/'`), "host");
    // More than one packet, so both sides fragment and reassemble.
    await sh(first, `ping -6 -c 1 -s 3000 ${ROUTER}`);
  });

  await t.test("the host and another guest reach a server in a guest", async () => {
    await serve(first, "first");
    const connection = await connect_with_retry(() =>
      router.connect(addresses[0]!, { port: 8080 }),
    );
    const writer = connection.writable.getWriter();
    await writer.write(new TextEncoder().encode("GET /name HTTP/1.0\r\n\r\n"));
    const reply = new TextDecoder().decode(await collect(connection.readable));
    assert.match(reply, /\r\n\r\nfirst$/);
    assert.equal(await sh(second, `wget -qO- 'http://[${addresses[0]}]:8080/name'`), "first");
  });
});
