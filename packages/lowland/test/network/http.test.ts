// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fetchToHttp } from "../../src/network/fetch-to-http.ts";
import {
  ByteReader,
  chunked_body,
  chunked_encoder,
  declared_raw_body,
  strip_hop_by_hop,
} from "../../src/network/http.ts";
import { httpToFetch } from "../../src/network/http-to-fetch.ts";
import type { TcpConnection, TcpSession } from "../../src/network/types.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function bytes(...chunks: string[]) {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

/** A byte pipe that a reset can error from either end. */
function pipe() {
  let controller!: TransformStreamDefaultController<Uint8Array>;
  const stream = new TransformStream<Uint8Array, Uint8Array>({
    start(value) {
      controller = value;
    },
  });
  return {
    readable: stream.readable,
    writable: stream.writable,
    reset(reason: unknown) {
      try {
        controller.error(reason);
      } catch {
        // Already finished.
      }
    },
  };
}

const ADDRESS = { transport: "tcp", hostname: "10.0.0.1", port: 80 } as const;

/** A connected client and server: what a network hands each end. */
function connection_pair() {
  const up = pipe();
  const down = pipe();
  const abort = new AbortController();
  let closes = 0;
  const reset = (reason: unknown) => {
    up.reset(reason);
    down.reset(reason);
    abort.abort(reason);
  };
  const connection: TcpConnection = {
    readable: down.readable,
    writable: up.writable,
    localAddr: ADDRESS,
    remoteAddr: { ...ADDRESS, hostname: "10.0.0.2", port: 40000 },
    close() {
      closes++;
      reset(new Error("connection reset"));
    },
  };
  const session: TcpSession = {
    target: { hostname: "10.0.0.1", port: 80 },
    readable: up.readable,
    writable: down.writable,
    signal: abort.signal,
  };
  return { connection, session, reset, closes: () => closes };
}

/** Feeds raw bytes to a TCP handler and collects everything it sends back. */
async function exchange_raw(
  handler: (session: TcpSession) => void | PromiseLike<void>,
  ...request: string[]
) {
  const { connection, session } = connection_pair();
  const served = Promise.resolve(handler(session));
  const sent = bytes(...request).pipeTo(connection.writable);
  const response = await new Response(connection.readable).text();
  await served;
  await sent.catch(() => {});
  return response;
}

function split_response(raw: string) {
  const end = raw.indexOf("\r\n\r\n");
  const [line, ...fields] = raw.slice(0, end).split("\r\n");
  const headers = new Headers(
    fields.map((field) => {
      const colon = field.indexOf(":");
      return [field.slice(0, colon), field.slice(colon + 1).trim()] as [string, string];
    }),
  );
  return { line, headers, body: raw.slice(end + 4) };
}

describe("HTTP primitives", () => {
  it("splits a head from the body bytes behind it", async () => {
    const reader = new ByteReader(bytes("GET / HTTP/1.1\r\nHost: a\r\nX-Two: 1\r\n", "\r\nbody"));
    const head = await reader.head();
    assert.equal(head?.line, "GET / HTTP/1.1");
    assert.deepEqual(head?.rawHeaders, [
      ["Host", "a"],
      ["X-Two", "1"],
    ]);
    assert.equal(decoder.decode(await reader.take(Infinity)), "body");
    assert.equal(await reader.take(Infinity), undefined);
  });

  it("rejects bare LF line endings when strict", async () => {
    const reader = new ByteReader(bytes("GET / HTTP/1.1\nHost: a\n\n"), { strictCrlf: true });
    await assert.rejects(reader.head());
  });

  it("round-trips the chunked coding, dropping trailers", async () => {
    const encoded = bytes("hello", "", " world").pipeThrough(chunked_encoder());
    const wire = await new Response(encoded).text();
    assert.equal(wire, "5\r\nhello\r\n6\r\n world\r\n0\r\n\r\n");
    const trailered = wire.replace(/\r\n$/, "X-Trailer: 1\r\n\r\n");
    const decoded = chunked_body(new ByteReader(bytes(trailered)));
    assert.equal(await new Response(decoded).text(), "hello world");
  });

  it("refuses ambiguous framing", async () => {
    const head = async (text: string) => (await new ByteReader(bytes(text)).head())!;
    // Duplicate lengths, which Headers would merge, are a smuggling attempt.
    await head("POST / HTTP/1.1\r\nContent-Length: 1\r\nContent-Length: 1\r\n\r\n").then((h) =>
      assert.throws(() => declared_raw_body(h), /duplicate content-length/),
    );
    await head("POST / HTTP/1.1\r\nContent-Length: 1\r\nTransfer-Encoding: chunked\r\n\r\n").then(
      (h) => assert.throws(() => declared_raw_body(h), /both/),
    );
    assert.equal(
      declared_raw_body(await head("POST / HTTP/1.1\r\nContent-Length: 12\r\n\r\n")),
      12,
    );
  });

  it("strips hop-by-hop fields and those Connection names", () => {
    const headers = new Headers({
      connection: "keep-alive, x-private",
      "keep-alive": "timeout=5",
      "x-private": "1",
      "transfer-encoding": "chunked",
      "x-public": "1",
    });
    strip_hop_by_hop(headers);
    assert.deepEqual([...headers], [["x-public", "1"]]);
  });
});

describe("httpToFetch", () => {
  it("translates a plaintext request into HTTPS fetch and streams the reply", async () => {
    let seen: Request | undefined;
    let seen_body = "";
    const handler = httpToFetch(async (request) => {
      seen = request;
      seen_body = await request.text();
      return new Response("hi there", {
        status: 201,
        statusText: "Created",
        headers: { "x-reply": "1", "content-length": "999", connection: "keep-alive" },
      });
    });
    const raw = await exchange_raw(
      handler,
      "POST /path?q=1 HTTP/1.1\r\nHost: example.test:8443\r\nConnection: x-drop\r\nX-Drop: 1\r\n",
      "X-Keep: 2\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n",
      "2\r\nde\r\n0\r\n\r\n",
    );
    assert.equal(seen?.url, "https://example.test:8443/path?q=1");
    assert.equal(seen?.method, "POST");
    assert.equal(seen?.headers.get("x-keep"), "2");
    assert.equal(seen?.headers.get("x-drop"), null);
    assert.equal(seen?.headers.get("host"), null);
    assert.equal(seen?.redirect, "manual");
    assert.equal(seen_body, "abcde");
    const response = split_response(raw);
    assert.equal(response.line, "HTTP/1.1 201 Created");
    assert.equal(response.headers.get("connection"), "close");
    assert.equal(response.headers.get("content-length"), null);
    assert.equal(response.headers.get("x-reply"), "1");
    assert.equal(response.body, "hi there");
  });

  it("acknowledges 100-continue before the upload", async () => {
    const raw = await exchange_raw(
      httpToFetch(async (request) => new Response(await request.text())),
      "PUT / HTTP/1.1\r\nHost: a.test\r\nExpect: 100-continue\r\nContent-Length: 4\r\n\r\nbody",
    );
    assert.match(raw, /^HTTP\/1\.1 100 Continue\r\n\r\nHTTP\/1\.1 200 /);
    assert.ok(raw.endsWith("\r\n\r\nbody"));
  });

  it("keeps a target that starts with two slashes as a path", async () => {
    let url: string | undefined;
    const handler = httpToFetch((request) => {
      url = request.url;
      return new Response("");
    });
    await exchange_raw(handler, "GET //v3.20/main HTTP/1.1\r\nHost: a.test\r\n\r\n");
    assert.equal(url, "https://a.test//v3.20/main");
  });

  it("maps an explicit port 80 to the HTTPS default", async () => {
    let url: string | undefined;
    const handler = httpToFetch((request) => {
      url = request.url;
      return new Response("");
    });
    await exchange_raw(handler, "GET / HTTP/1.1\r\nHost: a.test:80\r\n\r\n");
    assert.equal(url, "https://a.test/");
  });

  it("takes an HTTP/1.0 request without a Host to be for the address it came to", async () => {
    const urls: string[] = [];
    const handler = httpToFetch((request) => {
      urls.push(request.url);
      return new Response("");
    });
    await exchange_raw(handler, "GET /health HTTP/1.0\r\n\r\n");
    await exchange_raw(handler, "GET /health HTTP/1.0\r\nHost: a.test\r\n\r\n");
    assert.deepEqual(urls, ["https://10.0.0.1/health", "https://a.test/health"]);
  });

  it("answers what it cannot translate with an HTTP error", async () => {
    const never = httpToFetch(() => assert.fail("fetch must not run"));
    const status = async (...request: string[]) =>
      split_response(await exchange_raw(never, ...request)).line;
    assert.equal(
      await status("CONNECT a.test:443 HTTP/1.1\r\nHost: a.test\r\n\r\n"),
      "HTTP/1.1 400 Bad Request",
    );
    assert.equal(
      await status("GET / HTTP/1.1\r\nHost: a.test\r\nUpgrade: websocket\r\n\r\n"),
      "HTTP/1.1 501 Not Implemented",
    );
    assert.equal(await status("GET / HTTP/1.1\r\n\r\n"), "HTTP/1.1 400 Bad Request");
    assert.equal(
      await status("GET / HTTP/1.0\r\nHost: a.test\r\nHost: b.test\r\n\r\n"),
      "HTTP/1.1 400 Bad Request",
    );
    assert.equal(
      await status("GET / HTTP/1.1\r\nHost: a.test@evil.test\r\n\r\n"),
      "HTTP/1.1 400 Bad Request",
    );
    assert.equal(await status("GET / HTTP/1.1\nHost: a.test\n\n"), "HTTP/1.1 400 Bad Request");
    assert.equal(
      await status("GET / HTTP/1.1\r\nHost: a.test\r\nExpect: magic\r\n\r\n"),
      "HTTP/1.1 417 Expectation Failed",
    );
  });

  it("answers a failed fetch with 502", async () => {
    const raw = await exchange_raw(
      httpToFetch(() => Promise.reject(new TypeError("offline"))),
      "GET / HTTP/1.1\r\nHost: a.test\r\n\r\n",
    );
    assert.equal(split_response(raw).line, "HTTP/1.1 502 Bad Gateway");
  });

  it("sends no body for HEAD", async () => {
    const raw = await exchange_raw(
      httpToFetch(() => new Response("ignored")),
      "HEAD / HTTP/1.1\r\nHost: a.test\r\n\r\n",
    );
    assert.equal(split_response(raw).body, "");
  });

  it("carries header bytes outside ASCII unchanged", async () => {
    const raw = await exchange_raw(
      httpToFetch((request) => {
        // "à" ends in the byte 0xa0, which is a space in Latin-1.
        return new Response("", { headers: { "x-name": request.headers.get("x-name")! } });
      }),
      "GET / HTTP/1.1\r\nHost: a.test\r\nX-Name: 日本 voilà\r\n\r\n",
    );
    assert.match(raw, /\r\nx-name: 日本 voilà\r\n/);
  });

  it("stops an upload that the response did not wait for", async () => {
    const { connection, session } = connection_pair();
    const served = httpToFetch(() => new Response("no", { status: 413 }))(session);
    const writer = connection.writable.getWriter();
    void writer.write(
      encoder.encode("PUT / HTTP/1.1\r\nHost: a.test\r\nContent-Length: 9\r\n\r\nup"),
    );
    const raw = await new Response(connection.readable).text();
    assert.equal(split_response(raw).line, "HTTP/1.1 413 ");
    await served;
    await assert.rejects(writer.closed);
  });

  it("cancels a response body the guest will not receive", async () => {
    let cancelled = false;
    const body = new ReadableStream({
      cancel() {
        cancelled = true;
      },
    });
    await exchange_raw(
      httpToFetch(() => new Response(body)),
      "HEAD / HTTP/1.1\r\nHost: a.test\r\n\r\n",
    );
    assert.equal(cancelled, true);
  });

  it("finishes without a reply when the client sends nothing", async () => {
    const { connection, session } = connection_pair();
    const served = Promise.resolve(httpToFetch(() => assert.fail("no request"))(session));
    await connection.writable.close();
    await served;
    const read = connection.readable.getReader().read();
    const timeout = new Promise((resolve) => setTimeout(resolve, 20, "nothing"));
    assert.equal(await Promise.race([read, timeout]), "nothing");
  });

  it("aborts the fetch when the session resets", async () => {
    const started = Promise.withResolvers<AbortSignal>();
    const handler = httpToFetch(
      (request) =>
        new Promise<Response>((_resolve, reject) => {
          started.resolve(request.signal);
          request.signal.addEventListener("abort", () => reject(request.signal.reason));
        }),
    );
    const { connection, session, reset } = connection_pair();
    const served = Promise.resolve(handler(session));
    const writer = connection.writable.getWriter();
    await writer.write(encoder.encode("GET / HTTP/1.1\r\nHost: a.test\r\n\r\n"));
    const signal = await started.promise;
    const reason = new Error("guest reset");
    reset(reason);
    assert.equal(signal.aborted, true);
    await assert.rejects(served);
  });
});

/** Reads a request without a body, or with a chunked one, up to its last byte. */
async function read_request(reader: ReadableStreamDefaultReader<Uint8Array>) {
  let text = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) throw new Error("the client left before its request ended");
    text += decoder.decode(value, { stream: true });
    const end = /\r\ntransfer-encoding: chunked\r\n/.test(text) ? "\r\n0\r\n\r\n" : "\r\n\r\n";
    if (text.endsWith(end)) return text;
  }
}

/** A fake HTTP server on the far end of one connection. */
function server(
  respond: (
    request: string,
    writer: WritableStreamDefaultWriter<Uint8Array>,
    reader: ReadableStreamDefaultReader<Uint8Array>,
  ) => Promise<void>,
) {
  const requests: string[] = [];
  const pairs: ReturnType<typeof connection_pair>[] = [];
  const connect = async ({ signal }: { signal: AbortSignal }) => {
    signal.throwIfAborted();
    const pair = connection_pair();
    pairs.push(pair);
    signal.addEventListener("abort", () => pair.connection.close(), { once: true });
    void (async () => {
      const reader = pair.session.readable.getReader();
      const request = await read_request(reader);
      requests.push(request);
      const writer = pair.session.writable.getWriter();
      await respond(request, writer, reader);
    })().catch(() => {});
    return pair.connection;
  };
  return { connect, requests, pairs };
}

describe("fetchToHttp", () => {
  it("serializes the request and parses a chunked response", async () => {
    const { connect, requests } = server(async (_request, writer) => {
      await writer.write(
        encoder.encode(
          "HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nX-Reply: 1\r\n\r\n",
        ),
      );
      await writer.write(encoder.encode("5\r\nhello\r\n0\r\n\r\n"));
      await writer.close();
    });
    const handler = fetchToHttp(connect);
    const response = await handler(
      new Request("https://public.test/a/b?c=d", {
        method: "POST",
        headers: { connection: "x-hop", "x-hop": "1", "x-end": "2" },
        body: bytes("up", "load"),
        duplex: "half",
      } as RequestInit),
    );
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("x-reply"), "1");
    assert.equal(response.headers.get("transfer-encoding"), null);
    assert.equal(await response.text(), "hello");
    const { line, headers, body } = split_response(requests[0]!);
    assert.equal(line, "POST /a/b?c=d HTTP/1.1");
    assert.equal(headers.get("host"), "public.test");
    assert.equal(headers.get("connection"), "close");
    assert.equal(headers.get("transfer-encoding"), "chunked");
    assert.equal(headers.get("x-hop"), null);
    assert.equal(headers.get("x-end"), "2");
    assert.equal(body, "2\r\nup\r\n4\r\nload\r\n0\r\n\r\n");
  });

  it("keeps its side open until the response ends", async () => {
    // Go, nginx and Python servers take an earlier end for a client that left.
    const { connect } = server(async (_request, writer, reader) => {
      const left = reader.read().then(
        () => true,
        () => true,
      );
      const waited = new Promise<false>((resolve) => setTimeout(resolve, 20, false));
      if (await Promise.race([left, waited])) return writer.close();
      await writer.write(encoder.encode("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok"));
    });
    const response = await fetchToHttp(connect)(new Request("http://a.test/"));
    assert.equal(await response.text(), "ok");
  });

  it("keeps sending a body after the server starts to respond", async () => {
    const pair = connection_pair();
    const first = Promise.withResolvers<void>();
    const body = new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          controller.enqueue(encoder.encode("before "));
          await first.promise;
          controller.enqueue(encoder.encode("after"));
          controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    const pending = fetchToHttp(async () => pair.connection)(
      new Request("http://a.test/", { method: "POST", body, duplex: "half" } as RequestInit),
    );
    const writer = pair.session.writable.getWriter();
    const received = read_request(pair.session.readable.getReader());
    await writer.write(encoder.encode("HTTP/1.1 200 OK\r\n\r\n"));
    const response = await pending;
    first.resolve();
    assert.match(await received, /before .*after/s);
    await writer.close();
    assert.equal(await response.text(), "");
  });

  it("declares the length of an empty POST, but not of a GET", async () => {
    const { connect, requests } = server(async (_request, writer) => {
      await writer.write(encoder.encode("HTTP/1.1 204 No Content\r\n\r\n"));
    });
    const handler = fetchToHttp(connect);
    await handler(new Request("http://a.test/", { method: "POST" }));
    await handler(new Request("http://a.test/"));
    assert.deepEqual(
      requests.map((request) => split_response(request).headers.get("content-length")),
      ["0", null],
    );
  });

  it("reads a body to the end of the connection without framing", async () => {
    const { connect } = server(async (_request, writer) => {
      await writer.write(encoder.encode("HTTP/1.0 200 OK\r\n\r\npart one, "));
      await writer.write(encoder.encode("part two"));
      await writer.close();
    });
    const response = await fetchToHttp(connect)(new Request("http://a.test/"));
    assert.equal(await response.text(), "part one, part two");
  });

  it("accepts a header that is not ASCII, such as a file name", async () => {
    const { connect } = server(async (_request, writer) => {
      await writer.write(
        encoder.encode('HTTP/1.1 200 OK\r\nContent-Disposition: filename="日本.txt"\r\n\r\nok'),
      );
      await writer.close();
    });
    const response = await fetchToHttp(connect)(new Request("http://a.test/"));
    // Fetch represents each byte as one code point.
    const value = Uint8Array.from(response.headers.get("content-disposition")!, (char) =>
      char.charCodeAt(0),
    );
    assert.equal(decoder.decode(value), 'filename="日本.txt"');
  });

  it("gives no body for 204 and closes the connection", async () => {
    const { connect, pairs } = server(async (_request, writer) => {
      await writer.write(encoder.encode("HTTP/1.1 204 No Content\r\n\r\n"));
    });
    const response = await fetchToHttp(connect)(new Request("http://a.test/"));
    assert.equal(response.status, 204);
    assert.equal(response.body, null);
    assert.equal(pairs[0]!.closes(), 1);
  });

  it("rejects when the server closes before responding", async () => {
    const { connect, pairs } = server(async (_request, writer) => writer.close());
    await assert.rejects(
      fetchToHttp(connect)(new Request("http://a.test/")),
      /closed the connection before responding/,
    );
    assert.ok(pairs[0]!.closes() >= 1);
  });

  it("passes the request's signal to connect and rejects with its reason", async () => {
    const { connect, pairs } = server(async () => {
      // Never responds.
    });
    const abort = new AbortController();
    const pending = fetchToHttp(connect)(new Request("http://a.test/", { signal: abort.signal }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    const reason = new Error("caller gave up");
    abort.abort(reason);
    await assert.rejects(pending, (error) => error === reason);
    assert.ok(pairs[0]!.closes() >= 1);
  });

  it("closes the connection when the response body is cancelled", async () => {
    const { connect, pairs } = server(async (_request, writer) => {
      await writer.write(encoder.encode("HTTP/1.1 200 OK\r\n\r\nstream"));
    });
    const response = await fetchToHttp(connect)(new Request("http://a.test/"));
    const reader = response.body!.getReader();
    assert.equal(decoder.decode((await reader.read()).value), "stream");
    await reader.cancel();
    assert.equal(pairs[0]!.closes(), 1);
  });
});

describe("fetchToHttp and httpToFetch back to back", () => {
  /** A fetch that goes over HTTP/1 through an in-memory connection. */
  function loop(upstream: (request: Request) => Response | PromiseLike<Response>) {
    const handler = httpToFetch(upstream);
    const served: Promise<void>[] = [];
    const fetch = fetchToHttp(async ({ signal }) => {
      const pair = connection_pair();
      signal.addEventListener("abort", () => pair.connection.close(), { once: true });
      served.push(Promise.resolve(handler(pair.session)).catch(() => {}));
      return pair.connection;
    });
    return { fetch, served };
  }

  it("carries a streaming upload and download end to end", async () => {
    const upload_seen = Promise.withResolvers<string>();
    const second = Promise.withResolvers<void>();
    const { fetch, served } = loop(async (request) => {
      assert.equal(request.url, "https://origin.test/echo?x=1");
      assert.equal(request.headers.get("x-custom"), "yes");
      upload_seen.resolve(await request.text());
      return new Response(
        new ReadableStream({
          async start(controller) {
            controller.enqueue(encoder.encode("first "));
            await second.promise;
            controller.enqueue(encoder.encode("second"));
            controller.close();
          },
        }),
        { status: 202, headers: { "x-upstream": "1" } },
      );
    });
    const response = await fetch(
      new Request("http://origin.test/echo?x=1", {
        method: "POST",
        headers: { "x-custom": "yes" },
        body: bytes("streamed ", "upload"),
        duplex: "half",
      } as RequestInit),
    );
    assert.equal(await upload_seen.promise, "streamed upload");
    assert.equal(response.status, 202);
    assert.equal(response.headers.get("x-upstream"), "1");
    const reader = response.body!.getReader();
    // The first chunk arrives before the upstream produces the second.
    assert.equal(decoder.decode((await reader.read()).value), "first ");
    second.resolve();
    let rest = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      rest += decoder.decode(value);
    }
    assert.equal(rest, "second");
    await Promise.all(served);
  });

  it("surfaces an upstream failure as 502", async () => {
    const { fetch } = loop(() => Promise.reject(new TypeError("no route")));
    const response = await fetch(new Request("http://origin.test/"));
    assert.equal(response.status, 502);
    assert.equal(await response.text(), "Bad Gateway\n");
  });

  it("aborts the upstream fetch when the caller aborts", async () => {
    const upstream_signal = Promise.withResolvers<AbortSignal>();
    const { fetch, served } = loop(
      (request) =>
        new Promise<Response>((_resolve, reject) => {
          upstream_signal.resolve(request.signal);
          request.signal.addEventListener("abort", () => reject(request.signal.reason));
        }),
    );
    const abort = new AbortController();
    const pending = fetch(new Request("http://origin.test/", { signal: abort.signal }));
    const signal = await upstream_signal.promise;
    abort.abort(new Error("stop"));
    await assert.rejects(pending);
    await Promise.all(served);
    assert.equal(signal.aborted, true);
  });
});
