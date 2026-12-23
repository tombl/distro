import assert from "node:assert/strict";
import { fetchToHttp } from "../../src/network/index.ts";
import type { TestGuest } from "./fixture.ts";
import { network_test_case } from "./network-fixture.ts";
import { connect_with_retry } from "./helpers.ts";

const encoder = new TextEncoder();

// tcpsvd hands the socket to the program as stdin and stdout. Read the whole
// request before replying: closing with unread data resets the connection,
// which would race the canned response. The client keeps its side open, so
// stop at the blank line that ends the head, and count the body's bytes.
const READ_HEAD = 'while IFS= read -r line; do echo "$line"; [ "$line" = "\r" ] && break; done';

function serve(guest: TestGuest, port: number, script: string) {
  return guest.spawn(["tcpsvd", "-c", "2", "0.0.0.0", String(port), "sh", "-c", script]);
}

network_test_case("fetchToHttp", async (t, fixture) => {
  const guest = await fixture.spawn();
  const via = (port: number) =>
    fetchToHttp(({ signal }) => fixture.router.connect(guest.address, { port, signal }));
  const fetch = via(8080);

  await t.test("serves a site over busybox httpd", async () => {
    await guest.fs.mkdir("/tmp/www", { recursive: true });
    await guest.fs.writeFile("/tmp/www/index.html", encoder.encode("<h1>hello</h1>\n"));
    const server = await guest.spawn(["/usr/sbin/httpd", "-f", "-p", "8080", "-h", "/tmp/www"]);
    try {
      const ok = await connect_with_retry(() =>
        fetch(new Request("http://guest.example/index.html")),
      );
      assert.equal(ok.status, 200);
      assert.match(ok.headers.get("content-type") ?? "", /text\/html/);
      assert.equal(await ok.text(), "<h1>hello</h1>\n");

      const missing = await fetch(new Request("http://guest.example/nope"));
      assert.equal(missing.status, 404);
      await missing.text();

      const head = await fetch(new Request("http://guest.example/index.html", { method: "HEAD" }));
      assert.equal(head.status, 200);
      assert.equal(await head.text(), "");
    } finally {
      await server.kill();
    }
  });

  await t.test("decodes a chunked response and discards trailers", async () => {
    await guest.fs.writeFile(
      "/tmp/chunked",
      encoder.encode(
        "HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\ntrailer: x-sum\r\n\r\n" +
          "5\r\nhello\r\n6\r\n world\r\n0\r\nx-sum: 42\r\n\r\n",
      ),
    );
    const server = await serve(guest, 8081, `${READ_HEAD} >/dev/null; cat /tmp/chunked`);
    const done = via(8081);
    try {
      const res = await connect_with_retry(() => done(new Request("http://guest.example/")));
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("transfer-encoding"), null);
      assert.equal(res.headers.get("x-sum"), null);
      assert.equal(await res.text(), "hello world");
    } finally {
      await server.kill();
    }
  });

  await t.test("reads an HTTP/1.0 close-delimited response", async () => {
    await guest.fs.writeFile(
      "/tmp/http10",
      encoder.encode("HTTP/1.0 200 OK\r\ncontent-type: text/plain\r\n\r\nclose delimited body"),
    );
    const server = await serve(guest, 8082, `${READ_HEAD} >/dev/null; cat /tmp/http10`);
    const done = via(8082);
    try {
      const res = await connect_with_retry(() => done(new Request("http://guest.example/")));
      assert.equal(res.status, 200);
      assert.equal(await res.text(), "close delimited body");
    } finally {
      await server.kill();
    }
  });

  await t.test("handles a 204 with no body", async () => {
    await guest.fs.writeFile("/tmp/no-content", encoder.encode("HTTP/1.1 204 No Content\r\n\r\n"));
    const server = await serve(guest, 8083, `${READ_HEAD} >/dev/null; cat /tmp/no-content`);
    const done = via(8083);
    try {
      const res = await connect_with_retry(() => done(new Request("http://guest.example/")));
      assert.equal(res.status, 204);
      assert.equal(await res.text(), "");
    } finally {
      await server.kill();
    }
  });

  const canned = "HTTP/1.1 200 OK\r\ncontent-length: 0\r\n\r\n";

  await t.test("serializes a bodyless GET", async () => {
    await guest.fs.writeFile("/tmp/resp-get", encoder.encode(canned));
    const server = await serve(guest, 8084, `${READ_HEAD} >/tmp/cap-get; cat /tmp/resp-get`);
    const done = via(8084);
    try {
      const res = await connect_with_retry(() =>
        done(new Request("http://guest.example/foo?bar=1")),
      );
      assert.equal(res.status, 200);
      await res.text();
      const captured = await guest.fs.readTextFile("/tmp/cap-get");
      assert.match(captured, /^GET \/foo\?bar=1 HTTP\/1\.1\r\n/);
      assert.match(captured, /\r\nhost: guest\.example\r\n/);
      assert.match(captured, /\r\nconnection: close\r\n/);
      assert.doesNotMatch(captured, /transfer-encoding|content-length/i);
      assert.ok(captured.endsWith("\r\n\r\n"));
    } finally {
      await server.kill();
    }
  });

  await t.test("serializes a POST with a content-length body", async () => {
    await guest.fs.writeFile("/tmp/resp-post", encoder.encode(canned));
    const server = await serve(
      guest,
      8085,
      `{ ${READ_HEAD}; head -c 10; } >/tmp/cap-post; cat /tmp/resp-post`,
    );
    const done = via(8085);
    try {
      // undici only exposes content-length when the caller sets it explicitly.
      const res = await connect_with_retry(() =>
        done(
          new Request("http://guest.example/submit", {
            method: "POST",
            body: "hello body",
            headers: { "content-length": "10" },
          }),
        ),
      );
      assert.equal(res.status, 200);
      await res.text();
      const captured = await guest.fs.readTextFile("/tmp/cap-post");
      assert.match(captured, /^POST \/submit HTTP\/1\.1\r\n/);
      assert.match(captured, /\r\ncontent-length: 10\r\n/);
      assert.doesNotMatch(captured, /transfer-encoding/i);
      assert.ok(captured.endsWith("\r\n\r\nhello body"));
    } finally {
      await server.kill();
    }
  });

  await t.test("serializes a streamed body as chunked", async () => {
    await guest.fs.writeFile("/tmp/resp-stream", encoder.encode(canned));
    const chunks = "9\r\nchunk-one\r\n9\r\nchunk-two\r\n0\r\n\r\n";
    const server = await serve(
      guest,
      8086,
      `{ ${READ_HEAD}; head -c ${chunks.length}; } >/tmp/cap-stream; cat /tmp/resp-stream`,
    );
    const done = via(8086);
    try {
      const res = await connect_with_retry(() => {
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode("chunk-one"));
            controller.enqueue(encoder.encode("chunk-two"));
            controller.close();
          },
        });
        // Node requires `duplex` when streaming a request body; the lib type omits it.
        const init = { method: "POST", body, duplex: "half" } as RequestInit;
        return done(new Request("http://guest.example/stream", init));
      });
      assert.equal(res.status, 200);
      await res.text();
      const captured = await guest.fs.readTextFile("/tmp/cap-stream");
      assert.match(captured, /\r\ntransfer-encoding: chunked\r\n/);
      assert.ok(captured.endsWith(chunks));
    } finally {
      await server.kill();
    }
  });

  await t.test("POST echo through httpd CGI", async () => {
    await guest.fs.mkdir("/tmp/www/cgi-bin", { recursive: true });
    // A shell CGI script: the header block, then cat streams the request body
    // (httpd frames CGI stdin by CONTENT_LENGTH) straight back as the response.
    await guest.fs.writeFile(
      "/tmp/www/cgi-bin/echo",
      encoder.encode("#!/bin/sh\necho 'Content-type: text/plain'\necho\ncat\n"),
    );
    await guest.fs.chmod("/tmp/www/cgi-bin/echo", 0o755);
    const server = await guest.spawn(["/usr/sbin/httpd", "-f", "-p", "8087", "-h", "/tmp/www"]);
    const done = via(8087);
    try {
      const res = await connect_with_retry(() =>
        done(
          new Request("http://guest.example/cgi-bin/echo", {
            method: "POST",
            body: "echo me",
            headers: { "content-length": "7" },
          }),
        ),
      );
      assert.equal(res.status, 200);
      assert.match(res.headers.get("content-type") ?? "", /text\/plain/);
      assert.equal(await res.text(), "echo me");
    } finally {
      await server.kill();
    }
  });

  await t.test("returns an early final response without finishing the upload", async () => {
    await guest.fs.writeFile(
      "/tmp/too-large",
      encoder.encode("HTTP/1.1 413 Content Too Large\r\ncontent-length: 0\r\n\r\n"),
    );
    // Exit immediately after the response without draining stdin: the complete
    // HTTP response must win over the upload write failure caused by close.
    const server = await serve(guest, 8088, "cat /tmp/too-large");
    const done = via(8088);
    try {
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          controller.enqueue(new Uint8Array(64 * 1024));
        },
      });
      const init = { method: "POST", body, duplex: "half" } as RequestInit;
      const response = await connect_with_retry(() =>
        done(new Request("http://guest.example/upload", init)),
      );
      assert.equal(response.status, 413);
      await response.body?.cancel();
    } finally {
      await server.kill();
    }
  });

  await t.test("rejects an already-aborted request before connecting", async () => {
    const controller = new AbortController();
    controller.abort(new Error("cancelled"));
    await assert.rejects(
      via(65535)(new Request("http://guest.example/", { signal: controller.signal })),
      /cancelled/,
    );
  });
});
