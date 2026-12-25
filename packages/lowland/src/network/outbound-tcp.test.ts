import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer as create_http_server, type Server as HttpServer } from "node:http";
import { createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { setTimeout } from "node:timers/promises";
import { guest_test, type OutboundSession, type TestFixture } from "../../test/guest.ts";
import { collect, pattern_bytes } from "../../test/helpers.ts";

const decoder = new TextDecoder();

async function listen<T extends Server | HttpServer>(server: T) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return (server.address() as AddressInfo).port;
}

function session_for(fixture: TestFixture, port: number): OutboundSession {
  const session = fixture.outbound.findLast((session) => session.target.port === port);
  assert.ok(session, `no outbound session to port ${port}`);
  return session;
}

/** Both directions ended with a FIN, and nothing reset the flow. */
async function assert_graceful(session: OutboundSession) {
  const pipes = await session.pipes;
  assert.deepEqual(
    pipes.map((pipe) => (pipe.status === "rejected" ? String(pipe.reason) : pipe.status)),
    ["fulfilled", "fulfilled"],
  );
  assert.equal(session.signal.aborted, false, String(session.signal.reason));
}

guest_test("outbound TCP", async (t, fixture) => {
  const guest = await fixture.spawn();

  async function run(command: string) {
    const process = await guest.spawn(["/bin/sh", "-c", command]);
    const [stdout, stderr, status] = await Promise.all([
      collect(process.stdout),
      collect(process.stderr),
      process.status,
    ]);
    return { stdout: decoder.decode(stdout), stderr: decoder.decode(stderr), status };
  }

  // Each response is complete and followed by the server's FIN straight
  // away: the case where an early reset would cut the guest off.
  async function serve(body: Uint8Array, fn: (url: string, port: number) => Promise<void>) {
    const sockets: Socket[] = [];
    const server = create_http_server((_request, response) => {
      response.setHeader("connection", "close");
      response.setHeader("content-length", body.byteLength);
      response.end(body);
    });
    server.on("connection", (socket) => sockets.push(socket));
    const port = await listen(server);
    try {
      await fn(`http://${fixture.network.gateway}:${port}/`, port);
    } finally {
      server.close();
      for (const socket of sockets) socket.destroy();
    }
  }

  await t.test("delivers a complete response, then FIN, without a reset", async () => {
    const body = pattern_bytes(1256);
    await serve(body, async (url, port) => {
      for (let attempt = 0; attempt < 4; attempt++) {
        const result = await run(`wget -O /tmp/out ${url} && wc -c < /tmp/out`);
        assert.equal(result.stderr.includes("reset"), false, result.stderr);
        assert.deepEqual(result.status, { success: true, code: 0, signal: null }, result.stderr);
        assert.equal(result.stdout.trim(), String(body.byteLength));
        await assert_graceful(session_for(fixture, port));
      }
    });
  });

  await t.test("delivers a large response intact", async () => {
    const body = pattern_bytes(8 * 1024 * 1024);
    const digest = createHash("sha256").update(body).digest("hex");
    await serve(body, async (url, port) => {
      const result = await run(`wget -qO- ${url} | sha256sum`);
      assert.deepEqual(result.status, { success: true, code: 0, signal: null }, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout.split(" ")[0], digest);
      await assert_graceful(session_for(fixture, port));
    });
  });

  await t.test("delivers a response delimited by the server's FIN", async () => {
    // No Content-Length: wget reads until EOF and only then closes its side,
    // so the host must pass on the server's FIN while staying half-open.
    const body = pattern_bytes(4096);
    const server = createServer((socket) => {
      socket.on("error", () => {});
      socket.once("data", () => {
        socket.write("HTTP/1.0 200 OK\r\n\r\n");
        socket.end(body);
      });
    });
    const port = await listen(server);
    try {
      const result = await run(
        `wget -O /tmp/out http://${fixture.network.gateway}:${port}/ && wc -c < /tmp/out`,
      );
      assert.deepEqual(result.status, { success: true, code: 0, signal: null }, result.stderr);
      assert.equal(result.stdout.trim(), String(body.byteLength));
      await assert_graceful(session_for(fixture, port));
    } finally {
      server.close();
    }
  });

  await t.test("ends the session's readable when the guest closes first", async () => {
    // The host echoes but keeps its side open until it sees the guest's FIN.
    const received = Promise.withResolvers<{ data: string; error?: Error }>();
    const server = createServer({ allowHalfOpen: true }, (socket) => {
      const chunks: Buffer[] = [];
      socket.on("data", (chunk) => {
        chunks.push(Buffer.from(chunk));
        socket.write(chunk);
      });
      socket.on("error", (error) => received.resolve({ data: "", error }));
      socket.on("end", () => {
        received.resolve({ data: Buffer.concat(chunks).toString() });
        socket.end();
      });
    });
    const port = await listen(server);
    try {
      // `connect` writes, reads back the echo, then closes.
      const reply = guest.spawn([
        "/tmp/network-test",
        "connect",
        fixture.network.gateway,
        String(port),
        "guest closes first",
      ]);
      const outcome = await received.promise;
      assert.equal(outcome.error, undefined);
      assert.equal(outcome.data, "guest closes first");
      const process = await reply;
      const [stdout, stderr, status] = await Promise.all([
        collect(process.stdout),
        collect(process.stderr),
        process.status,
      ]);
      assert.equal(decoder.decode(stderr), "");
      assert.equal(decoder.decode(stdout), "guest closes first");
      assert.deepEqual(status, { success: true, code: 0, signal: null });
      await assert_graceful(session_for(fixture, port));
    } finally {
      server.close();
    }
  });

  await t.test("aborts the signal when the guest resets", async () => {
    // Data the guest never reads makes its close an RST rather than a FIN.
    const server = createServer((socket) => {
      socket.on("error", () => {});
      socket.write(pattern_bytes(64 * 1024));
    });
    const port = await listen(server);
    try {
      const result = await guest.spawn([
        "/tmp/network-test",
        "connect",
        fixture.network.gateway,
        String(port),
        "x",
      ]);
      await Promise.all([collect(result.stdout), collect(result.stderr), result.status]);
      const session = session_for(fixture, port);
      const pipes = await session.pipes;
      assert.equal(session.signal.aborted, true);
      assert.match(String(session.signal.reason), /guest reset TCP connection/);
      assert.deepEqual(
        pipes.map((pipe) => pipe.status),
        ["rejected", "rejected"],
      );
    } finally {
      server.close();
    }
  });

  await t.test("takes data from the guest at the host's pace", async () => {
    // More than the buffers between the two hold, so the guest has to wait.
    const length = 8 * 1024 * 1024;
    const received = Promise.withResolvers<string>();
    const server = createServer(async (socket) => {
      const hash = createHash("sha256");
      for await (const chunk of socket) {
        hash.update(chunk);
        await setTimeout(1);
      }
      received.resolve(hash.digest("hex"));
    });
    const port = await listen(server);
    // Linux counts the segments that it had to send again.
    const resent = async () => {
      const { stdout } = await run("awk '/^Tcp: [0-9]/ { print $13 }' /proc/net/snmp");
      return Number(stdout);
    };
    try {
      const before = await resent();
      await run(`head -c ${length} /dev/zero | nc ${fixture.network.gateway} ${port}`);
      const expected = createHash("sha256").update(new Uint8Array(length)).digest("hex");
      assert.equal(await received.promise, expected);
      const again = (await resent()) - before;
      assert.ok(again < 10, `the guest sent ${again} segments again`);
    } finally {
      server.close();
    }
  });

  await t.test("answers the guest's keepalives", async () => {
    // The guest checks an idle connection after a second, and gives up on it
    // two seconds later. BusyBox's telnet asks for keepalives.
    const settings = "echo 1 > ${name}_time; echo 2 > ${name}_intvl; echo 1 > ${name}_probes";
    await run(`name=/proc/sys/net/ipv4/tcp_keepalive; ${settings}`);
    const server = createServer((socket) => {
      socket.on("error", () => {});
      void setTimeout(4000).then(() => socket.end("still here"));
    });
    const port = await listen(server);
    try {
      const { stdout } = await run(`sleep 5 | telnet ${fixture.network.gateway} ${port}`);
      assert.match(stdout, /still here/);
    } finally {
      server.close();
    }
  });

  // Last: it closes the network.
  await t.test("aborts a gracefully closed session when the network closes", async () => {
    const body = pattern_bytes(1256);
    await serve(body, async (url, port) => {
      fixture.lingering.add(port);
      const result = await run(`wget -qO- ${url} | wc -c`);
      assert.equal(result.stdout.trim(), String(body.byteLength), result.stderr);
      const session = session_for(fixture, port);
      await assert_graceful(session);
      fixture.network.close();
      assert.equal(session.signal.aborted, true);
      assert.match(String(session.signal.reason), /network closed/);
    });
  });
});
