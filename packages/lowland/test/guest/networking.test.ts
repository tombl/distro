import assert from "node:assert/strict";
import { createSocket } from "node:dgram";
import { once } from "node:events";
import { nodeUdpProxy } from "../../src/node/network.ts";
import { createServer, type AddressInfo } from "node:net";
import { network_test_case } from "./network-fixture.ts";
import { collect, connect_with_retry, pattern_bytes, read_with_retransmit } from "./helpers.ts";

network_test_case("networking", async (t, fixture) => {
  const guest = await fixture.spawn();

  await t.test("connects from the host over TCP", async () => {
    const server = await guest.spawn(["/tmp/network-test", "listen", "tcp", "12001"]);
    const server_output = collect(server.stdout);
    const server_error = collect(server.stderr);
    const connection = await connect_with_retry(() =>
      fixture.router.connect(guest.address, { port: 12001 }),
    );
    const writer = connection.writable.getWriter();
    await writer.write(new TextEncoder().encode("host to guest"));
    await writer.close();
    assert.equal(new TextDecoder().decode(await collect(connection.readable)), "host to guest");
    assert.deepEqual(await server.status, {
      success: true,
      code: 0,
      signal: null,
    });
    assert.equal((await server_output).byteLength, 0);
    assert.equal((await server_error).byteLength, 0);
  });

  await t.test("backpressures guest TCP output until the host reads", async () => {
    const length = 256 * 1024;
    const server = await guest.spawn([
      "/tmp/network-test",
      "listen",
      "tcp",
      "12005",
      String(length),
    ]);
    const server_output = collect(server.stdout);
    const server_error = collect(server.stderr);
    const connection = await connect_with_retry(() =>
      fixture.router.connect(guest.address, { port: 12005 }),
    );
    const still_sending = Symbol("still sending");
    const before_read = await Promise.race([
      server.status,
      new Promise<typeof still_sending>((resolve) =>
        setTimeout(() => resolve(still_sending), 1_000),
      ),
    ]);
    assert.equal(before_read, still_sending);
    assert.deepEqual(await collect(connection.readable), pattern_bytes(length));
    connection.close();
    assert.deepEqual(await server.status, {
      success: true,
      code: 0,
      signal: null,
    });
    assert.equal((await server_output).byteLength, 0);
    assert.equal((await server_error).byteLength, 0);
  });

  await t.test("backpressures host TCP output until the guest reads", async () => {
    const length = 1024 * 1024;
    const server = await guest.spawn([
      "/tmp/network-test",
      "receive",
      "tcp",
      "12006",
      String(length),
      "5",
    ]);
    const server_output = collect(server.stdout);
    const server_error = collect(server.stderr);
    const connection = await connect_with_retry(() =>
      fixture.router.connect(guest.address, { port: 12006 }),
    );
    const writer = connection.writable.getWriter();
    const write = writer.write(pattern_bytes(length));
    const still_writing = Symbol("still writing");
    const before_read = await Promise.race([
      write,
      new Promise<typeof still_writing>((resolve) =>
        setTimeout(() => resolve(still_writing), 1_000),
      ),
    ]);
    assert.equal(before_read, still_writing);
    await write;
    await writer.close();
    assert.deepEqual(await server.status, {
      success: true,
      code: 0,
      signal: null,
    });
    assert.equal((await server_output).byteLength, 0);
    assert.equal((await server_error).byteLength, 0);
  });

  await t.test("connects from the host over UDP", async () => {
    const server = await guest.spawn(["/tmp/network-test", "listen", "udp", "12002"]);
    const server_output = collect(server.stdout);
    const server_error = collect(server.stderr);
    const connection = await fixture.router.connect(guest.address, {
      port: 12002,
      transport: "udp",
    });
    const writer = connection.writable.getWriter();
    const reader = connection.readable.getReader();
    const payload = new TextEncoder().encode("host datagram");
    const datagram = await read_with_retransmit(reader, () => writer.write(payload));
    assert.equal(datagram.done, false);
    assert.equal(new TextDecoder().decode(datagram.value), "host datagram");
    connection.close();
    assert.deepEqual(await server.status, {
      success: true,
      code: 0,
      signal: null,
    });
    assert.equal((await server_output).byteLength, 0);
    assert.equal((await server_error).byteLength, 0);
  });

  await t.test("transfers a maximum-size UDP datagram", async () => {
    const server = await guest.spawn(["/tmp/network-test", "listen", "udp", "12004"]);
    const server_output = collect(server.stdout);
    const server_error = collect(server.stderr);
    const connection = await fixture.router.connect(guest.address, {
      port: 12004,
      transport: "udp",
    });
    const writer = connection.writable.getWriter();
    const reader = connection.readable.getReader();
    const payload = pattern_bytes(65507);
    const datagram = await read_with_retransmit(reader, () => writer.write(payload));
    assert.equal(datagram.done, false);
    assert.deepEqual(datagram.value, payload);
    connection.close();
    assert.deepEqual(await server.status, {
      success: true,
      code: 0,
      signal: null,
    });
    assert.equal((await server_output).byteLength, 0);
    assert.equal((await server_error).byteLength, 0);
  });

  await t.test("connects from the guest to the host", async () => {
    let settle_echo!: (error?: Error) => void;
    const host_echo = new Promise<void>((resolve, reject) => {
      settle_echo = (error) => (error ? reject(error) : resolve());
    });
    const listener = createServer((connection) => {
      connection.on("error", settle_echo);
      connection.on("close", () => settle_echo());
      connection.pipe(connection);
    });
    listener.once("close", () => settle_echo());
    await new Promise<void>((resolve, reject) => {
      listener.once("error", reject);
      listener.listen(0, "127.0.0.1", resolve);
    });
    const address = listener.address() as AddressInfo;
    try {
      const outbound = await guest.spawn([
        "/tmp/network-test",
        "connect",
        fixture.server,
        String(address.port),
        "guest to host",
      ]);
      const [output, error, status] = await Promise.all([
        collect(outbound.stdout),
        collect(outbound.stderr),
        outbound.status,
      ]);
      await host_echo;
      assert.equal(new TextDecoder().decode(output), "guest to host");
      assert.equal(error.byteLength, 0);
      assert.deepEqual(status, { success: true, code: 0, signal: null });
    } finally {
      listener.close();
      await host_echo.catch(() => undefined);
    }
  });

  await t.test("forwards guest UDP through the gateway and a real Node socket", async () => {
    const server = createSocket("udp4");
    server.on("message", (data, peer) => server.send(data, peer.port, peer.address));
    server.bind(0, "127.0.0.1");
    await once(server, "listening");
    try {
      // The target is outside the guest's subnet. Redirect it only at the proxy.
      const destination = "198.51.100.12";
      const proxy = nodeUdpProxy();
      using forward = fixture.router.forwardUdp((session) =>
        proxy({ ...session, target: { ...session.target, hostname: "127.0.0.1" } }),
      );
      const result = await guest.run([
        "/tmp/network-test",
        "connect-udp",
        destination,
        String(server.address().port),
        "UDP echo",
      ]);
      assert.equal(result.status.code, 0, new TextDecoder().decode(result.stderr));
      assert.equal(new TextDecoder().decode(result.stdout), "UDP echo");
    } finally {
      server.close();
    }
  });

  await t.test("answers guest pings to the router", async () => {
    // The larger payload is fragmented in both directions.
    for (const size of ["56", "4000"]) {
      const result = await guest.run(
        ["ping", "-c", "2", "-W", "5", "-s", size, fixture.router.address],
        { signal: AbortSignal.timeout(20_000) },
      );
      const output = new TextDecoder().decode(result.stdout);
      assert.equal(result.status.code, 0, output + new TextDecoder().decode(result.stderr));
      assert.match(output, /2 packets transmitted, 2 packets received, 0% packet loss/);
    }
  });

  await t.test("connects between guests", async () => {
    const second = await fixture.spawn();
    const server = await guest.spawn(["/tmp/network-test", "listen", "tcp", "12003"]);
    const server_output = collect(server.stdout);
    const server_error = collect(server.stderr);
    await new Promise((resolve) => setTimeout(resolve, 25));
    const client = await second.spawn([
      "/tmp/network-test",
      "connect",
      guest.address,
      "12003",
      "guest to guest",
    ]);
    const [output, error, status] = await Promise.all([
      collect(client.stdout),
      collect(client.stderr),
      client.status,
    ]);
    assert.equal(new TextDecoder().decode(output), "guest to guest");
    assert.equal(error.byteLength, 0);
    assert.deepEqual(status, { success: true, code: 0, signal: null });
    assert.deepEqual(await server.status, {
      success: true,
      code: 0,
      signal: null,
    });
    assert.equal((await server_output).byteLength, 0);
    assert.equal((await server_error).byteLength, 0);
  });
});
