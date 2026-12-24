import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { networkDevice } from "../../src/devices/index.ts";
import {
  dhcpServer,
  dnsServer,
  ethernetNetwork,
  httpToFetch,
  ipv4Host,
  type TcpHandler,
} from "../../src/network/index.ts";
import { guest_test, type TestFixture, type TestGuest } from "./fixture.ts";
import { collect, pattern_bytes } from "./helpers.ts";

const decoder = new TextDecoder();

// The test server terminates plain HTTP, so map the https origin the adapter
// builds onto its loopback port. fetch overwrites Host from the target URL, so
// the reconstructed authority is preserved in a header the server can assert.
function loopback_fetch(port: number): (request: Request) => Promise<Response> {
  return (request) => {
    const url = new URL(request.url);
    const headers = new Headers(request.headers);
    headers.set("x-origin-host", url.host);
    const target = new URL(`http://127.0.0.1:${port}${url.pathname}${url.search}`);
    return globalThis.fetch(target, {
      method: request.method,
      headers,
      body: request.body,
      duplex: "half",
    } as RequestInit);
  };
}

async function with_guest(
  fixture: TestFixture,
  handle: TcpHandler,
  fn: (guest: TestGuest) => Promise<void>,
) {
  using lan = ethernetNetwork();
  using host = ipv4Host(lan, "192.0.2.1/24");
  using dhcp = dhcpServer(host, { dns: [host.address] });
  using dns = dnsServer(host, () => [{ type: "A", data: host.address }]);
  using http = host.listenTcp(80, handle);
  const guest = await fixture.spawn([networkDevice(lan, { dhcp: true })]);
  await fn(guest);
}

async function listen(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return (server.address() as AddressInfo).port;
}

guest_test("resolves any name and reconstructs the request over fetch", async (_t, fixture) => {
  let seen: { method?: string; url?: string; host?: string } = {};
  const server = createServer((request, response) => {
    seen = {
      method: request.method,
      url: request.url,
      host: request.headers["x-origin-host"] as string,
    };
    response.end("hello from the server");
  });
  const port = await listen(server);
  try {
    await with_guest(fixture, httpToFetch(loopback_fetch(port)), async (guest) => {
      const wget = await guest.spawn(["wget", "-q", "-O", "-", "http://example.test/greeting"]);
      const [output, status] = await Promise.all([collect(wget.stdout), wget.status]);
      assert.equal(decoder.decode(output), "hello from the server");
      assert.deepEqual(status, { success: true, code: 0, signal: null });
    });
  } finally {
    server.close();
  }
  assert.equal(seen.method, "GET");
  assert.equal(seen.url, "/greeting");
  assert.equal(seen.host, "example.test");
});

guest_test("streams a large response through with its bytes intact", async (_t, fixture) => {
  const payload = pattern_bytes(1 << 20);
  const server = createServer((_request, response) => response.end(Buffer.from(payload)));
  const port = await listen(server);
  try {
    await with_guest(fixture, httpToFetch(loopback_fetch(port)), async (guest) => {
      const wget = await guest.spawn(["wget", "-q", "-O", "-", "http://example.test/blob"]);
      const [output, status] = await Promise.all([collect(wget.stdout), wget.status]);
      assert.deepEqual(output, payload);
      assert.deepEqual(status, { success: true, code: 0, signal: null });
    });
  } finally {
    server.close();
  }
});

guest_test(
  "streams concurrent large responses into one guest without loss",
  async (_t, fixture) => {
    const payload = pattern_bytes(1 << 20);
    const server = createServer((_request, response) => response.end(Buffer.from(payload)));
    const port = await listen(server);
    try {
      await with_guest(fixture, httpToFetch(loopback_fetch(port)), async (guest) => {
        const downloads = await Promise.all(
          Array.from({ length: 6 }, (_, i) =>
            guest.spawn(["wget", "-q", "-O", "-", `http://example.test/blob${i}`]),
          ),
        );
        for (const wget of downloads) {
          const [output, status] = await Promise.all([collect(wget.stdout), wget.status]);
          assert.deepEqual(output, payload);
          assert.deepEqual(status, { success: true, code: 0, signal: null });
        }
      });
    } finally {
      server.close();
    }
  },
);

guest_test("serializes a 502 when fetch rejects", async (_t, fixture) => {
  const handle = httpToFetch(() => Promise.reject(new Error("upstream is unreachable")));
  await with_guest(fixture, handle, async (guest) => {
    const request = "GET /down HTTP/1.1\r\nHost: example.test\r\nConnection: close\r\n\r\n";
    const nc = await guest.spawn(["sh", "-c", `printf '${request}' | nc 192.0.2.1 80`]);
    const output = decoder.decode(await collect(nc.stdout));
    assert.match(output, /^HTTP\/1\.1 502 Bad Gateway/);
    assert.match(output, /Bad Gateway\n$/);
    assert.doesNotMatch(output, /upstream is unreachable/);
  });
});

guest_test(
  "rejecting before first I/O refuses the pending guest connection",
  async (_t, fixture) => {
    let aborted = false;
    const handle: TcpHandler = (session) => {
      session.signal.addEventListener("abort", () => (aborted = true), { once: true });
      throw new Error("refused before activation");
    };
    await with_guest(fixture, handle, async (guest) => {
      const nc = await guest.spawn(["nc", "-w", "1", "192.0.2.1", "80"]);
      assert.equal((await nc.status).success, false);
    });
    assert.equal(aborted, true);
  },
);
