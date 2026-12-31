import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { consoleDevice, entropyDevice } from "../machine/index.ts";
import { type Guest, guestAgent } from "../guest/index.ts";
import {
  createNetwork,
  hostFetchNetwork,
  type NetworkAttachment,
  type NetworkOptions,
  type TcpSession,
} from "./index.ts";
import { ByteReader } from "./http.ts";
import { boot_system } from "../../test/guest.ts";
import {
  assert_bytes,
  closed_input,
  collect,
  console_output,
  pattern_bytes,
} from "../../test/helpers.ts";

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

type NetworkedGuest = Guest & { readonly network: NetworkAttachment };

async function with_guest(options: NetworkOptions, fn: (guest: NetworkedGuest) => Promise<void>) {
  const network = createNetwork(options);
  const agent = guestAgent();
  const attachment = network.attach(agent);
  const { machine, guest } = await boot_system(
    [consoleDevice(closed_input(), console_output()), entropyDevice(), attachment],
    agent,
  );
  try {
    await fn({ ...guest, network: attachment });
  } finally {
    network.close();
    machine.close();
    await machine.closed;
  }
}

async function listen(server: Server) {
  // Node's fetch loses the end of a response if the server closes the connection
  // while a slow guest is still reading.
  server.keepAliveTimeout = 0;
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return (server.address() as AddressInfo).port;
}

test("resolves any name and reconstructs the request over fetch", async () => {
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
    await with_guest(hostFetchNetwork({ fetch: loopback_fetch(port) }), async (guest) => {
      const wget = await guest.exec(["wget", "-q", "-O", "-", "http://example.test/greeting"]);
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

test("streams a large response through with its bytes intact", async () => {
  const payload = pattern_bytes(1 << 20);
  const server = createServer((_request, response) => response.end(Buffer.from(payload)));
  const port = await listen(server);
  try {
    await with_guest(hostFetchNetwork({ fetch: loopback_fetch(port) }), async (guest) => {
      const wget = await guest.exec(["wget", "-q", "-O", "-", "http://example.test/blob"]);
      const [output, status] = await Promise.all([collect(wget.stdout), wget.status]);
      assert_bytes(output, payload);
      assert.deepEqual(status, { success: true, code: 0, signal: null });
    });
  } finally {
    server.close();
  }
});

test("streams concurrent large responses into one guest without loss", async () => {
  const payload = pattern_bytes(1 << 20);
  const server = createServer((_request, response) => response.end(Buffer.from(payload)));
  const port = await listen(server);
  try {
    await with_guest(hostFetchNetwork({ fetch: loopback_fetch(port) }), async (guest) => {
      const downloads = await Promise.all(
        Array.from({ length: 6 }, (_, i) =>
          guest.exec(["wget", "-q", "-O", "-", `http://example.test/blob${i}`]),
        ),
      );
      for (const wget of downloads) {
        const [output, status] = await Promise.all([collect(wget.stdout), wget.status]);
        assert_bytes(output, payload);
        assert.deepEqual(status, { success: true, code: 0, signal: null });
      }
    });
  } finally {
    server.close();
  }
});

test("serializes a 502 when fetch rejects", async () => {
  const network = hostFetchNetwork({
    fetch: () => Promise.reject(new Error("upstream is unreachable")),
  });
  await with_guest(network, async (guest) => {
    const request = "GET /down HTTP/1.1\r\nHost: example.test\r\nConnection: close\r\n\r\n";
    const nc = await guest.exec(["sh", "-c", `printf '${request}' | nc 198.18.0.1 80`]);
    const output = decoder.decode(await collect(nc.stdout));
    assert.match(output, /^HTTP\/1\.1 502 Bad Gateway/);
    assert.match(output, /Bad Gateway\n$/);
    assert.doesNotMatch(output, /upstream is unreachable/);
  });
});

test("keeps header bytes and paths as they are, and cancels a body it doesn't send", async () => {
  let seen: Request | undefined;
  let cancelled = false;
  const network = hostFetchNetwork({
    fetch(request) {
      seen = request;
      const body = new ReadableStream({ cancel: () => void (cancelled = true) });
      return new Response(body, { headers: { "x-reply": "caf\xe9" } });
    },
  });
  await with_guest(network, async (guest) => {
    // "voilà" in UTF-8 ends in 0xa0, which is a space to JavaScript's trim().
    const request =
      "HEAD //other.test/x HTTP/1.1\\r\\nHost: example.test:80\\r\\nX-Name: voil\\303\\240\\r\\n\\r\\n";
    const nc = await guest.exec(["sh", "-c", `printf '${request}' | nc 198.18.0.1 80`]);
    const output = Buffer.from(await collect(nc.stdout)).toString("latin1");
    assert.match(output, /^HTTP\/1\.1 200 /);
    assert.match(output, /\r\nx-reply: caf\xe9\r\n/);
  });
  assert.equal(seen?.url, "https://example.test//other.test/x");
  assert.equal(seen.headers.get("x-name"), "voil\xc3\xa0");
  assert.equal(cancelled, true);
});

test("takes an HTTP/1.0 request without a Host to be for the address it was sent to", async () => {
  const urls: string[] = [];
  const network = hostFetchNetwork({
    async fetch(request) {
      urls.push(request.url);
      return new Response("ok");
    },
  });
  const status = async (request: string) => {
    const output = new TransformStream<Uint8Array, Uint8Array>();
    const [response] = await Promise.all([
      collect(output.readable),
      network.connectTcp({
        target: { hostname: "10.0.0.7", port: 8080 },
        readable: new Blob([request]).stream(),
        writable: output.writable,
        signal: new AbortController().signal,
      }),
    ]);
    return decoder.decode(response).split(" ")[1];
  };
  assert.equal(await status("GET /health HTTP/1.0\r\n\r\n"), "200");
  assert.equal(await status("GET /health HTTP/1.0\r\nHost: a.test\r\n\r\n"), "200");
  assert.equal(await status("GET / HTTP/1.0\r\nHost: a.test\r\nHost: b.test\r\n\r\n"), "400");
  assert.equal(await status("GET / HTTP/1.1\r\n\r\n"), "400");
  assert.deepEqual(urls, ["https://10.0.0.7:8080/health", "https://a.test/health"]);
});

test("streams request bodies larger than the former adapter cap", async () => {
  const length = 17 * 1024 * 1024;
  let received = 0;
  const network = hostFetchNetwork({
    async fetch(request) {
      for await (const chunk of request.body ?? []) received += chunk.byteLength;
      return new Response("ok");
    },
  });
  const input = new TransformStream<Uint8Array, Uint8Array>();
  const output = new TransformStream<Uint8Array, Uint8Array>();
  const session: TcpSession = {
    target: { hostname: "198.18.0.1", port: 80 },
    readable: input.readable,
    writable: output.writable,
    signal: new AbortController().signal,
  };
  const handled = Promise.resolve().then(() => network.connectTcp(session));
  const response = collect(output.readable);
  const writer = input.writable.getWriter();
  await writer.write(
    new TextEncoder().encode(
      `POST /large HTTP/1.1\r\nHost: example.test\r\nContent-Length: ${length}\r\n\r\n`,
    ),
  );
  const chunk = new Uint8Array(1024 * 1024);
  for (let written = 0; written < length; written += chunk.byteLength) await writer.write(chunk);
  await writer.close();
  const [, bytes] = await Promise.all([handled, response]);
  assert.equal(received, length);
  assert.match(decoder.decode(bytes), /^HTTP\/1\.1 200/);
});

test("backpressures an upstream fetch response when the guest stops reading", async () => {
  let pulls = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulls++;
      controller.enqueue(new Uint8Array(1024));
    },
  });
  const network = hostFetchNetwork({ fetch: () => Promise.resolve(new Response(body)) });
  const input = new TransformStream<Uint8Array, Uint8Array>();
  const output = new TransformStream<Uint8Array, Uint8Array>();
  const abort = new AbortController();
  const session: TcpSession = {
    target: { hostname: "198.18.0.1", port: 80 },
    readable: input.readable,
    writable: output.writable,
    signal: abort.signal,
  };
  const handled = Promise.resolve().then(() => network.connectTcp(session));
  const response = new ByteReader(output.readable);
  const response_head = response.head();
  const writer = input.writable.getWriter();
  await writer.write(new TextEncoder().encode("GET / HTTP/1.1\r\nHost: example.test\r\n\r\n"));
  const request_closed = writer.close();
  assert.equal((await response_head)?.line, "HTTP/1.1 200 ");
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(pulls <= 2, `upstream body was pulled ${pulls} times without downstream reads`);
  await response.cancel("test complete");
  await assert.rejects(handled);
  await request_closed.catch(() => {});
});

test("rejecting before first I/O refuses the pending guest connection", async () => {
  let aborted = false;
  const options: NetworkOptions = {
    resolveDns: () => Promise.resolve(["198.18.0.1"]),
    connectTcp(session) {
      session.signal.addEventListener("abort", () => (aborted = true), { once: true });
      throw new Error("refused before activation");
    },
  };
  await with_guest(options, async (guest) => {
    const nc = await guest.exec(["nc", "-w", "1", "198.18.0.1", "80"]);
    assert.equal((await nc.status).success, false);
  });
  assert.equal(aborted, true);
});
