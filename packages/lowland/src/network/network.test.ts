import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type AddressInfo } from "node:net";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { read_artifact } from "../../test/artifact.ts";
import { network_test } from "../../test/disks.ts";
import { boot_system, guest_test } from "../../test/guest.ts";
import {
  assert_bytes,
  collect,
  connect_with_retry,
  pattern_bytes,
  read_with_retransmit,
} from "../../test/helpers.ts";
import { guestAgent } from "../guest/index.ts";
import { createNetwork } from "./network.ts";

guest_test("networking", async (t, fixture) => {
  const guest = await fixture.spawn();

  await t.test("connects from the host over TCP", async () => {
    const server = await guest.exec(["/tmp/network-test", "listen", "tcp", "12001"]);
    const server_output = collect(server.stdout);
    const server_error = collect(server.stderr);
    const connection = await connect_with_retry(() => guest.network.connect({ port: 12001 }));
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
    const server = await guest.exec([
      "/tmp/network-test",
      "listen",
      "tcp",
      "12005",
      String(length),
    ]);
    const server_output = collect(server.stdout);
    const server_error = collect(server.stderr);
    const connection = await connect_with_retry(() => guest.network.connect({ port: 12005 }));
    const still_sending = Symbol("still sending");
    const before_read = await Promise.race([
      server.status,
      new Promise<typeof still_sending>((resolve) =>
        setTimeout(() => resolve(still_sending), 1_000),
      ),
    ]);
    assert.equal(before_read, still_sending);
    assert_bytes(await collect(connection.readable), pattern_bytes(length));
    connection.close();
    assert.deepEqual(await server.status, {
      success: true,
      code: 0,
      signal: null,
    });
    assert.equal((await server_output).byteLength, 0);
    assert.equal((await server_error).byteLength, 0);
  });

  await t.test("keeps what the guest sent when a reset follows", async () => {
    const server = await guest.exec(["/tmp/network-test", "listen", "tcp", "12008", "50000"]);
    const connection = await connect_with_retry(() => guest.network.connect({ port: 12008 }));
    await server.status;
    await new Promise((resolve) => setTimeout(resolve, 100));
    // The guest has closed its socket, so it answers more data with a reset.
    await assert.rejects(connection.writable.getWriter().write(new Uint8Array(1)), /reset/);
    assert_bytes(await collect(connection.readable), pattern_bytes(50000));
  });

  await t.test("aborts a write that the guest has no room for", async () => {
    const server = await guest.exec(["sh", "-c", "nc -l -p 12009 | sleep 30"]);
    const connection = await connect_with_retry(() => guest.network.connect({ port: 12009 }));
    const writer = connection.writable.getWriter();
    const reason = new Error("enough");
    const written = assert.rejects(writer.write(new Uint8Array(8 << 20)), (e) => e === reason);
    await new Promise((resolve) => setTimeout(resolve, 200));
    await writer.abort(reason);
    await written;
    await assert.rejects(collect(connection.readable), (error) => error === reason);
    await server.close();
  });

  await t.test("backpressures host TCP output until the guest reads", async () => {
    const length = 1024 * 1024;
    const server = await guest.exec([
      "/tmp/network-test",
      "receive",
      "tcp",
      "12006",
      String(length),
      "5",
    ]);
    const server_output = collect(server.stdout);
    const server_error = collect(server.stderr);
    const connection = await connect_with_retry(() => guest.network.connect({ port: 12006 }));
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

  await t.test("waits for a guest that is too busy to accept", async () => {
    // One connection at a time. Linux drops the first segment of a connection
    // when two others wait already.
    const server = await guest.exec(["tcpsvd", "-b", "1", "-c", "1", "0", "12007", "cat"]);
    await connect_with_retry(() => guest.network.connect({ port: 12007 })).then((c) => c.close());
    const answers = Array.from({ length: 6 }, async (_, index) => {
      const connection = await guest.network.connect({ port: 12007 });
      const writer = connection.writable.getWriter();
      await writer.write(Uint8Array.of(index));
      await writer.close();
      return collect(connection.readable);
    });
    const expected = answers.map((_, index) => Uint8Array.of(index));
    assert.deepEqual(await Promise.all(answers), expected);
    await server.kill();
  });

  await t.test("connects from the host over UDP", async () => {
    const server = await guest.exec(["/tmp/network-test", "listen", "udp", "12002"]);
    const server_output = collect(server.stdout);
    const server_error = collect(server.stderr);
    const connection = await guest.network.connect({ port: 12002, transport: "udp" });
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
    const server = await guest.exec(["/tmp/network-test", "listen", "udp", "12004"]);
    const server_output = collect(server.stdout);
    const server_error = collect(server.stderr);
    const connection = await guest.network.connect({ port: 12004, transport: "udp" });
    const writer = connection.writable.getWriter();
    const reader = connection.readable.getReader();
    const payload = pattern_bytes(65507);
    const datagram = await read_with_retransmit(reader, () => writer.write(payload));
    assert.equal(datagram.done, false);
    assert_bytes(datagram.value, payload);
    connection.close();
    assert.deepEqual(await server.status, {
      success: true,
      code: 0,
      signal: null,
    });
    assert.equal((await server_output).byteLength, 0);
    assert.equal((await server_error).byteLength, 0);
  });

  await t.test("answers pings", async () => {
    // The second kind takes three packets each way.
    for (const size of [56, 4000]) {
      const ping = `ping -c 3 -i 0.1 -s ${size} ${fixture.network.gateway}`;
      const { stdout } = await guest.run(["sh", "-c", ping]);
      assert.match(new TextDecoder().decode(stdout), / 3 packets received/);
    }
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
      const outbound = await guest.exec([
        "/tmp/network-test",
        "connect",
        fixture.network.gateway,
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

  await t.test("connects between guests", async () => {
    const second = await fixture.spawn();
    const server = await guest.exec(["/tmp/network-test", "listen", "tcp", "12003"]);
    const server_output = collect(server.stdout);
    const server_error = collect(server.stderr);
    await new Promise((resolve) => setTimeout(resolve, 25));
    const client = await second.exec([
      "/tmp/network-test",
      "connect",
      guest.network.address,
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

  await t.test("ends everything a guest has with the host when it is detached", async () => {
    const leaving = await fixture.spawn();
    const connections = [];
    for (const { exec, network } of [guest, leaving]) {
      await exec(["tcpsvd", "0", "12009", "cat"]);
      connections.push(await connect_with_retry(() => network.connect({ port: 12009 })));
    }
    const [staying, ended] = connections.map(({ readable, writable }) => ({
      reader: readable.getReader(),
      writer: writable.getWriter(),
    }));
    const udp = await leaving.network.connect({ port: 12010, transport: "udp" });

    const listener = createServer((socket) => void socket.on("error", () => {}));
    await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
    const { port } = listener.address() as AddressInfo;
    const connected = new Promise((resolve) => listener.once("connection", resolve));
    await leaving.exec(["nc", fixture.network.gateway, String(port)]);
    await connected;
    const { signal } = fixture.outbound.at(-1)!;

    const detached = once(signal, "abort");
    await leaving.machine.close();
    await detached;
    assert.match(String(signal.reason), /guest detached/);
    await assert.rejects(ended!.reader.read(), /guest detached/);
    assert.deepEqual(await udp.readable.getReader().read(), { done: true, value: undefined });
    await assert.rejects(leaving.network.connect({ port: 12009 }), /not attached/);
    listener.close();

    await staying!.writer.write(Uint8Array.of(1));
    assert.deepEqual((await staying!.reader.read()).value, Uint8Array.of(1));
  });
});

test("a UDP channel outlives datagrams from before the guest is up", async (t) => {
  const network = createNetwork({ connectTcp() {}, resolveDns: () => undefined });
  const agent = guestAgent();
  const attachment = network.attach(agent);
  const connect = () => attachment.connect({ port: 12011, transport: "udp" });
  const connection = await connect();
  const writer = connection.writable.getWriter();

  t.mock.timers.enable({ apis: ["setTimeout"] });
  let lost = false;
  const write = writer.write(Uint8Array.of(1)).then(() => (lost = true));
  for (let seconds = 0; seconds < 60 && !lost; seconds++) {
    t.mock.timers.tick(1000);
    await setImmediate();
  }
  assert.ok(lost, "the write still waits for the guest");
  await write;

  // Closing the channel ends a write that still waits.
  const closed = await connect();
  const waiting = closed.writable.getWriter().write(Uint8Array.of(1));
  await setImmediate();
  closed.close();
  await assert.rejects(waiting, /UDP connection is closed/);
  t.mock.timers.reset();

  const { machine, guest } = await boot_system([attachment], agent);
  await guest.fs.writeFile("/tmp/network-test", await read_artifact(network_test));
  await guest.fs.chmod("/tmp/network-test", 0o755);
  await guest.exec(["/tmp/network-test", "listen", "udp", "12011"]);
  const answer = await read_with_retransmit(connection.readable.getReader(), () =>
    writer.write(Uint8Array.of(2)),
  );
  assert.deepEqual(answer.value, Uint8Array.of(2));
  network.close();
  await machine.close();
});
