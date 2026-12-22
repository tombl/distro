import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { networkDevice } from "../../src/devices/index.ts";
import {
  ethernetNetwork,
  ipv4Host,
  dhcpServer,
  dnsServer,
  type IPv4Host,
  type EthernetNetwork,
} from "../../src/network/index.ts";
import { nodeTcpProxy } from "../../src/node/network.ts";
import { guest_test, type TestFixture, type TestGuest } from "./fixture.ts";
import { collect, connect_with_retry } from "./helpers.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

async function with_guest(
  fixture: TestFixture,
  lan: EthernetNetwork,
  router: IPv4Host,
  run: (guest: TestGuest, address: string) => Promise<void>,
) {
  using dhcp = dhcpServer(router, { gateway: router.address, dns: [router.address] });
  const nic = networkDevice(lan, { dhcp: true });
  const guest = await fixture.spawn([nic]);
  await run(guest, await dhcp.addressOf(nic, { signal: AbortSignal.timeout(5000) }));
}

async function sh(guest: TestGuest, command: string) {
  const result = await guest.run(["/bin/sh", "-c", command]);
  return {
    code: result.status.code,
    output: decoder.decode(result.stdout) + decoder.decode(result.stderr),
  };
}

guest_test("the kernel configures a networked machine from ip=", async (_t, fixture) => {
  using lan = ethernetNetwork();
  using router = ipv4Host(lan, "192.0.2.1/24");
  using resolver = dnsServer(router);
  await with_guest(fixture, lan, router, async (guest, address) => {
    assert.equal(address, "192.0.2.2");
    const cmdline = (await guest.fs.readTextFile("/proc/cmdline")).trim().split(" ");
    assert.deepEqual(
      cmdline.filter((arg) => arg.startsWith("ip=")),
      ["ip=dhcp"],
    );
    const pnp = await guest.fs.readTextFile("/proc/net/pnp");
    assert.match(pnp, /^#PROTO: DHCP$/m);
    assert.match(pnp, /^nameserver 192\.0\.2\.1$/m);
    // The image's resolv.conf is the kernel's.
    assert.equal(await guest.fs.readLink("/etc/resolv.conf"), "../proc/net/pnp");
    assert.equal(await guest.fs.readTextFile("/etc/resolv.conf"), pnp);

    const { code, output } = await sh(guest, "hostname; ifconfig eth0; ifconfig lo; route -n");
    assert.equal(code, 0, output);
    assert.match(output, /^lowland$/m);
    assert.match(output, /inet addr:192\.0\.2\.2 +Bcast:192\.0\.2\.255 +Mask:255\.255\.255\.0/);
    assert.match(output, /inet addr:127\.0\.0\.1/);
    assert.match(output, /^0\.0\.0\.0 +192\.0\.2\.1 +0\.0\.0\.0 +UG .* eth0$/m);
  });
});

guest_test("a guest without a network can still reach itself on loopback", async (_t, fixture) => {
  const guest = await fixture.spawn();
  const cmdline = await guest.fs.readTextFile("/proc/cmdline");
  assert.doesNotMatch(cmdline, /(^| )ip=/);
  const interfaces: string[] = [];
  for await (const entry of guest.fs.readDir("/sys/class/net")) interfaces.push(entry.name);
  assert.deepEqual(interfaces, ["lo"]);
  assert.equal(await guest.fs.readTextFile("/proc/net/pnp"), "#MANUAL\n");
  const { code, output } = await sh(guest, "ping -c 1 -W 2 127.0.0.1");
  assert.equal(code, 0, output);
  assert.match(output, /1 packets received/);
});

guest_test("a network without adapters refuses outbound TCP and DNS", async (_t, fixture) => {
  using lan = ethernetNetwork();
  using router = ipv4Host(lan, "192.0.2.1/24");
  using resolver = dnsServer(router);
  await with_guest(fixture, lan, router, async (guest) => {
    const tcp = await sh(guest, "wget -qO- http://198.51.100.1/");
    assert.notEqual(tcp.code, 0);
    assert.match(
      tcp.output,
      /can't connect to remote host \(198\.51\.100\.1\): Connection refused/,
    );
    const gateway = await sh(guest, "wget -qO- http://192.0.2.1/");
    assert.match(
      gateway.output,
      /can't connect to remote host \(192\.0\.2\.1\): Connection refused/,
    );
    const dns = await sh(guest, "nslookup example.com");
    assert.notEqual(dns.code, 0);
    assert.match(dns.output, /can't find example\.com: REFUSED/);
  });
});

guest_test(
  "a network without adapters still carries connections into the guest",
  async (_t, fixture) => {
    using lan = ethernetNetwork();
    using router = ipv4Host(lan, "192.0.2.1/24");
    using resolver = dnsServer(router);
    await with_guest(fixture, lan, router, async (guest, address) => {
      // With its stdin at EOF, nc exits once the host closes.
      const server = await guest.spawn(["/bin/sh", "-c", "nc -l -p 8080 </dev/null"]);
      const received = collect(server.stdout);
      const connection = await connect_with_retry(() => router.connect(address, { port: 8080 }));
      const writer = connection.writable.getWriter();
      await writer.write(encoder.encode("from the host\n"));
      await writer.close();
      assert.equal(decoder.decode(await received), "from the host\n");
      await server.status;
    });
  },
);

guest_test("a guest learns that a DNS name does not exist", async (_t, fixture) => {
  using lan = ethernetNetwork();
  using router = ipv4Host(lan, "192.0.2.1/24");
  using dns = dnsServer(router, () => undefined);
  await with_guest(fixture, lan, router, async (guest) => {
    const { code, output } = await sh(guest, "nslookup missing.example");
    assert.notEqual(code, 0);
    assert.match(output, /can't find missing\.example: NXDOMAIN/);
  });
});

guest_test(
  "a guest looks up other record types, over TCP when they are long",
  async (_t, fixture) => {
    using lan = ethernetNetwork();
    using router = ipv4Host(lan, "192.0.2.1/24");
    const text = Array.from({ length: 10 }, (_, index) => `${index}:${"x".repeat(100)}`);
    using dns = dnsServer(router, () => [
      { type: "MX", data: { priority: 5, exchange: "mail.example" } },
      ...text.map((value) => ({ type: "TXT", data: [value] }) as const),
    ]);
    await with_guest(fixture, lan, router, async (guest) => {
      const mail = await sh(guest, "nslookup -type=mx example.test");
      assert.match(mail.output, /mail exchanger = 5 mail\.example/);
      // BusyBox nslookup only speaks UDP, so send the query by hand.
      const query =
        "\\0\\036\\0\\1\\1\\0\\0\\1\\0\\0\\0\\0\\0\\0\\7example\\4test\\0\\0\\020\\0\\1";
      const long = await sh(guest, `printf '${query}' | nc 192.0.2.1 53 | tr -cd '0-9:x'`);
      for (const value of text) assert(long.output.includes(value), value);
    });
  },
);

guest_test("nodeTcpProxy connects a guest to the host by a local DNS name", async (_t, fixture) => {
  const server = createServer((_request, response) => response.end("from the host\n"));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  const names: string[] = [];
  using lan = ethernetNetwork();
  using router = ipv4Host(lan, "192.0.2.1/24");
  const proxy = nodeTcpProxy();
  using _forward = router.forwardTcp((session) => {
    assert.equal(session.target.hostname, "198.51.100.1");
    return proxy({ ...session, target: { hostname: "127.0.0.1", port } });
  });
  using dns = dnsServer(router, async (name) => {
    names.push(name);
    return name === "host.lowland.test" ? [{ type: "A", data: "198.51.100.1" }] : undefined;
  });
  try {
    await with_guest(fixture, lan, router, async (guest) => {
      const { code, output } = await sh(guest, `wget -qO- http://host.lowland.test:${port}/`);
      assert.equal(code, 0, output);
      assert.equal(output, "from the host\n");
      assert(names.includes("host.lowland.test"));
    });
  } finally {
    server.close();
  }
});
