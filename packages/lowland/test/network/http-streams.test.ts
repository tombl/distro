import assert from "node:assert/strict";
import { test } from "node:test";
import {
  httpToFetch,
  fetchToHttp,
  type TcpSession,
  type TcpConnection,
} from "../../src/network/index.ts";
import { ByteReader } from "../../src/network/http.ts";
import { collect } from "./collect.ts";
const decoder = new TextDecoder();
test("streams request bodies larger than the former adapter cap", async () => {
  const length = 17 * 1024 * 1024;
  let received = 0;
  const handle = httpToFetch(async (request) => {
    for await (const chunk of request.body ?? []) received += chunk.byteLength;
    return new Response("ok");
  });
  const input = new TransformStream<Uint8Array, Uint8Array>();
  const output = new TransformStream<Uint8Array, Uint8Array>();
  const session: TcpSession = {
    target: { hostname: "192.0.2.1", port: 80 },
    readable: input.readable,
    writable: output.writable,
    signal: new AbortController().signal,
  };
  const handled = Promise.resolve().then(() => handle(session));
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
  const handle = httpToFetch(() => Promise.resolve(new Response(body)));
  const input = new TransformStream<Uint8Array, Uint8Array>();
  const output = new TransformStream<Uint8Array, Uint8Array>();
  const abort = new AbortController();
  const session: TcpSession = {
    target: { hostname: "192.0.2.1", port: 80 },
    readable: input.readable,
    writable: output.writable,
    signal: abort.signal,
  };
  const handled = Promise.resolve().then(() => handle(session));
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

test("fetchToHttp abort cancels a stalled request body", async () => {
  const started = Promise.withResolvers<void>();
  const cancelled = Promise.withResolvers<unknown>();
  let first = true;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (first) {
        first = false;
        controller.enqueue(new Uint8Array(1024));
        started.resolve();
      }
      return new Promise(() => {});
    },
    cancel(reason) {
      cancelled.resolve(reason);
    },
  });

  let incoming!: ReadableStreamDefaultController<Uint8Array>;
  let closed = false;
  const address = { transport: "tcp", hostname: "192.0.2.2", port: 8080 } as const;
  const connection: TcpConnection = {
    readable: new ReadableStream({ start: (controller) => (incoming = controller) }),
    writable: new WritableStream(),
    localAddr: address,
    remoteAddr: address,
    close() {
      if (closed) return;
      closed = true;
      incoming.error(new Error("connection closed"));
    },
  };
  const fetch = fetchToHttp(async ({ signal }) => {
    signal.addEventListener("abort", () => connection.close(), { once: true });
    if (signal.aborted) connection.close();
    return connection;
  });

  const controller = new AbortController();
  const init = { method: "POST", body, duplex: "half", signal: controller.signal } as RequestInit;
  const response = fetch(new Request("http://guest/", init));
  await started.promise;
  await new Promise((resolve) => setTimeout(resolve, 0));
  controller.abort(new Error("cancelled"));
  await assert.rejects(response, /cancelled/);
  await cancelled.promise;
  assert.equal(closed, true);
});
