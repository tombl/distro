// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { once } from "node:events";
import { syncBuiltinESMExports } from "node:module";
import net, {
  connect,
  createServer,
  type AddressInfo,
  type NetConnectOpts,
  type Server,
  type Socket,
} from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { describe, it } from "node:test";
import { createSocket, type Socket as UdpSocket } from "node:dgram";
import type { MacAddress } from "../../src/internal/ethernet.ts";
import type { TcpSession, UdpSession } from "../../src/network/types.ts";
import { natNetwork } from "../../src/node/nat.ts";
import { nodeTcpProxy, nodeUdpProxy, socket_readable } from "../../src/node/network.ts";

import {
  BROADCAST,
  ethernet,
  ipv4,
  rawPort,
  ipv6,
  ipv6_checksum,
  RST,
  SYN,
  tcp as tcp_segment,
  udp as udp_datagram,
} from "../network/wire.ts";

const encoder = new TextEncoder();

async function listen(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return (server.address() as AddressInfo).port;
}

/** A session as the network hands it over, with the guest's ends to drive. */
function session_to(port: number, signal = new AbortController().signal, hostname = "127.0.0.1") {
  const from_guest = new TransformStream<Uint8Array, Uint8Array>();
  const to_guest = new TransformStream<Uint8Array, Uint8Array>();
  const session: TcpSession = {
    target: { hostname, port },
    readable: from_guest.readable,
    writable: to_guest.writable,
    signal,
  };
  return { session, guest: { writable: from_guest.writable, readable: to_guest.readable } };
}

describe("nodeTcpProxy", () => {
  it("ends the guest's stream at the peer's FIN and keeps sending to the peer", async () => {
    // The server sends a line and half-closes, then waits for the guest's
    // reply until the guest half-closes too.
    const reply = Promise.withResolvers<string>();
    const server = createServer({ allowHalfOpen: true }, (socket) => {
      let received = "";
      socket.setEncoding("utf8").on("data", (chunk) => (received += chunk));
      socket.on("end", () => reply.resolve(received));
      socket.end("ready\n");
    });
    const port = await listen(server);
    try {
      const { session, guest } = session_to(port);
      const connected = nodeTcpProxy()(session);
      const writer = guest.writable.getWriter();
      // The guest's stream ends while the guest can still send.
      assert.equal(await new Response(guest.readable).text(), "ready\n");
      await writer.write(encoder.encode("after ready\n"));
      await writer.close();
      await connected;
      assert.equal(await reply.promise, "after ready\n");
    } finally {
      server.close();
    }
  });

  it("delivers the peer's reply after the guest finishes sending", async () => {
    // Like an HTTP client that shuts down its write side and waits.
    const server = createServer({ allowHalfOpen: true }, (socket) => {
      let received = "";
      socket.setEncoding("utf8").on("data", (chunk) => (received += chunk));
      socket.on("end", () => socket.end(`reply to ${received}`));
    });
    const port = await listen(server);
    try {
      const { session, guest } = session_to(port);
      const connected = nodeTcpProxy()(session);
      const writer = guest.writable.getWriter();
      await writer.write(encoder.encode("request\n"));
      await writer.close();
      assert.equal(await new Response(guest.readable).text(), "reply to request\n");
      await connected;
    } finally {
      server.close();
    }
  });

  it("refuses a session that was aborted before it connected", async () => {
    let connections = 0;
    const server = createServer(() => connections++);
    const port = await listen(server);
    try {
      const abort = new AbortController();
      const reason = new Error("the guest went away");
      abort.abort(reason);
      const { session } = session_to(port, abort.signal);
      await assert.rejects(Promise.resolve(nodeTcpProxy()(session)), reason);
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.equal(connections, 0);
    } finally {
      server.close();
    }
  });

  it("closes a connection that completes after its session aborted", async (t) => {
    const accepted = Promise.withResolvers<{ closed: Promise<unknown> }>();
    // Every socket, so that a regression fails rather than hangs.
    const sockets: Socket[] = [];
    const server = createServer((socket) => {
      sockets.push(socket);
      socket.on("error", () => {});
      accepted.resolve({ closed: once(socket, "close") });
    });
    const port = await listen(server);
    // The session aborts as the connection completes, before the proxy has
    // seen it, and Node keeps the connection: only the proxy can close it.
    const abort = new AbortController();
    const reason = new Error("the guest went away");
    const create = net.createConnection;
    t.mock.method(net, "createConnection", (options: NetConnectOpts) => {
      const socket = create(options);
      sockets.push(socket);
      socket.prependOnceListener("connect", () => abort.abort(reason));
      return socket;
    });
    syncBuiltinESMExports();
    try {
      const { session } = session_to(port, abort.signal);
      await assert.rejects(
        Promise.resolve(nodeTcpProxy()(session)),
        (error: Error) => error.name === "AbortError" && error.cause === reason,
      );
      const connection = await Promise.race([
        accepted.promise,
        delay(2000, undefined, { ref: false }),
      ]);
      assert.ok(connection, "the server never saw the connection");
      const open = delay(2000, "open", { ref: false });
      assert.equal(await Promise.race([connection.closed.then(() => "closed"), open]), "closed");
    } finally {
      t.mock.restoreAll();
      syncBuiltinESMExports();
      for (const socket of sockets) socket.destroy();
      server.close();
    }
  });

  it("closes a connection still flushing to a peer when its session aborts", async () => {
    // The peer sends its FIN at once and never reads, so the guest's data
    // fills the socket's buffers and its write never finishes, though the
    // guest has finished sending too.
    const accepted = Promise.withResolvers<{ closed: Promise<unknown> }>();
    const sockets: Socket[] = [];
    const server = createServer({ allowHalfOpen: true }, (socket) => {
      sockets.push(socket);
      socket.on("error", () => {});
      socket.pause();
      socket.end();
      accepted.resolve({ closed: once(socket, "close") });
    });
    const port = await listen(server);
    try {
      const abort = new AbortController();
      const { session, guest } = session_to(port, abort.signal);
      const connected = Promise.resolve(nodeTcpProxy()(session));
      void connected.catch(() => {});
      const { closed } = await accepted.promise;
      // Drain the peer's (empty) side to its FIN.
      await new Response(guest.readable).arrayBuffer();
      const writer = guest.writable.getWriter();
      void writer.write(new Uint8Array(16 * 1024 * 1024)).catch(() => {});
      void writer.close().catch(() => {});
      await delay(200);
      abort.abort(new Error("the network closed"));
      const settled = await Promise.race([
        connected.then(
          () => "resolved",
          () => "rejected",
        ),
        delay(2000, "pending", { ref: false }),
      ]);
      assert.notEqual(settled, "pending");
      // Reading again, the peer sees the connection end.
      for (const socket of sockets) socket.resume();
      const open = delay(2000, "open", { ref: false });
      assert.equal(await Promise.race([closed.then(() => "closed"), open]), "closed");
    } finally {
      for (const socket of sockets) socket.destroy();
      server.close();
    }
  });

  it("connects to the session's original destination", async (t) => {
    const hosts: (string | undefined)[] = [];
    const create = net.createConnection;
    t.mock.method(net, "createConnection", (options: NetConnectOpts) => {
      hosts.push((options as { host?: string }).host);
      return create({ ...options, host: "127.0.0.1", port: 1 } as NetConnectOpts);
    });
    syncBuiltinESMExports();
    try {
      const { session } = session_to(9, undefined, "192.0.2.9");
      await assert.rejects(Promise.resolve(nodeTcpProxy()(session)));
      assert.deepEqual(hosts, ["192.0.2.9"]);
    } finally {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    }
  });

  it("ignores a socket's events once its stream is cancelled", async () => {
    const server = createServer((socket) => socket.on("error", () => {}).end("data"));
    const port = await listen(server);
    try {
      const socket = connect(port, "127.0.0.1");
      await once(socket, "connect");
      // A failed destination cancels the stream and destroys the socket;
      // its close event must not close the cancelled stream.
      const closed = once(socket, "close");
      await socket_readable(socket).cancel();
      await closed;
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(socket.destroyed, true);
    } finally {
      server.close();
    }
  });
});

async function bind_udp(handler: (socket: UdpSocket, message: Buffer, port: number) => void) {
  const socket = createSocket("udp4");
  socket.on("message", (message, remote) => handler(socket, message, remote.port));
  socket.bind(0, "127.0.0.1");
  await once(socket, "listening");
  return { socket, port: socket.address().port };
}

/** A UDP session as the stack hands it over, with the client's ends to drive. */
function udp_session_to(
  port: number,
  signal = new AbortController().signal,
  hostname = "127.0.0.1",
  queue = 1,
) {
  const from_client = new TransformStream<Uint8Array, Uint8Array>();
  const to_client = new TransformStream<Uint8Array, Uint8Array>(
    {},
    new CountQueuingStrategy({ highWaterMark: queue }),
  );
  const session: UdpSession = {
    target: { hostname, port },
    readable: from_client.readable,
    writable: to_client.writable,
    signal,
  };
  return {
    session,
    client: { writable: from_client.writable, readable: to_client.readable },
  };
}

function settled(promise: Promise<unknown>, ms = 2000) {
  return Promise.race([
    promise.then(
      () => "resolved",
      () => "rejected",
    ),
    delay(ms, "pending", { ref: false }),
  ]);
}

describe("nodeUdpProxy", () => {
  it("relays datagrams both ways with their boundaries, including empty ones", async () => {
    const { socket: server, port } = await bind_udp((socket, message, from) =>
      socket.send(Buffer.concat([Buffer.from("echo:"), message]), from, "127.0.0.1"),
    );
    try {
      const abort = new AbortController();
      const { session, client } = udp_session_to(port, abort.signal);
      const proxied = Promise.resolve(nodeUdpProxy()(session));
      const writer = client.writable.getWriter();
      const reader = client.readable.getReader();
      const decoder = new TextDecoder();
      for (const datagram of ["one", "", "two three", "x".repeat(8000)]) {
        await writer.write(encoder.encode(datagram));
        const { value } = await reader.read();
        assert.equal(decoder.decode(value), `echo:${datagram}`);
      }
      abort.abort(new Error("idle"));
      assert.equal(await settled(proxied), "resolved");
    } finally {
      server.close();
    }
  });

  it("delivers an empty datagram from the peer", async () => {
    const { socket: server, port } = await bind_udp((socket, _message, from) =>
      socket.send(new Uint8Array(0), from, "127.0.0.1"),
    );
    try {
      const abort = new AbortController();
      const { session, client } = udp_session_to(port, abort.signal);
      const proxied = Promise.resolve(nodeUdpProxy()(session));
      const writer = client.writable.getWriter();
      const reader = client.readable.getReader();
      await writer.write(encoder.encode("ping"));
      const { value, done } = await reader.read();
      assert.equal(done, false);
      assert.equal(value!.byteLength, 0);
      abort.abort(new Error("idle"));
      assert.equal(await settled(proxied), "resolved");
    } finally {
      server.close();
    }
  });

  it("replies only from the session's peer", async () => {
    const { socket: server, port } = await bind_udp((socket, message, from) =>
      socket.send(message, from, "127.0.0.1"),
    );
    // Another socket learns the proxy's port and sends to it too.
    const proxy_port = Promise.withResolvers<number>();
    const { socket: tap } = await bind_udp(() => {});
    server.on("message", (_message, remote) => proxy_port.resolve(remote.port));
    try {
      const abort = new AbortController();
      const { session, client } = udp_session_to(port, abort.signal);
      const proxied = Promise.resolve(nodeUdpProxy()(session));
      const writer = client.writable.getWriter();
      const reader = client.readable.getReader();
      await writer.write(encoder.encode("first"));
      tap.send("intruder", await proxy_port.promise, "127.0.0.1");
      await delay(50);
      await writer.write(encoder.encode("second"));
      const received: string[] = [];
      for (let i = 0; i < 2; i++)
        received.push(new TextDecoder().decode((await reader.read()).value));
      assert.deepEqual(received, ["first", "second"]);
      abort.abort(new Error("idle"));
      assert.equal(await settled(proxied), "resolved");
    } finally {
      tap.close();
      server.close();
    }
  });

  it("drops the peer's datagrams while the client is not reading", async () => {
    const total = 500;
    const { socket: server, port } = await bind_udp((socket, _message, from) => {
      for (let i = 0; i < total; i++) socket.send(String(i), from, "127.0.0.1");
    });
    try {
      const abort = new AbortController();
      const { session, client } = udp_session_to(port, abort.signal);
      const proxied = Promise.resolve(nodeUdpProxy()(session));
      const writer = client.writable.getWriter();
      await writer.write(encoder.encode("flood me"));
      await delay(300);
      const reader = client.readable.getReader();
      const received: number[] = [];
      // The read that outlasts the queue stays pending for the next datagram.
      let read = reader.read();
      for (;;) {
        const next = await Promise.race([read, delay(200, undefined, { ref: false })]);
        if (!next || next.done) break;
        received.push(Number(new TextDecoder().decode(next.value)));
        read = reader.read();
      }
      assert.ok(received.length > 0, "nothing arrived");
      assert.ok(received.length < total, `all ${total} datagrams were queued`);
      assert.ok(received.length <= 64 + 4, `queued ${received.length} datagrams`);
      // What arrives keeps its order.
      assert.deepEqual(
        received,
        received.toSorted((a, b) => a - b),
      );
      // And the session still works afterwards.
      server.removeAllListeners("message");
      server.on("message", (message, from) => server.send(message, from.port, "127.0.0.1"));
      await writer.write(encoder.encode("after"));
      assert.equal(new TextDecoder().decode((await read).value), "after");
      abort.abort(new Error("idle"));
      assert.equal(await settled(proxied), "resolved");
    } finally {
      server.close();
    }
  });

  it("closes its socket when the session aborts", async () => {
    const proxy_port = Promise.withResolvers<number>();
    const { socket: server, port } = await bind_udp((_socket, _message, from) =>
      proxy_port.resolve(from),
    );
    try {
      const abort = new AbortController();
      const { session, client } = udp_session_to(port, abort.signal);
      const proxied = Promise.resolve(nodeUdpProxy()(session));
      const writer = client.writable.getWriter();
      void writer.write(encoder.encode("hello")).catch(() => {});
      const bound = await proxy_port.promise;
      abort.abort(new Error("idle"));
      assert.equal(await settled(proxied), "resolved");
      // The proxy's port is free again: nothing is bound to it.
      const probe = createSocket("udp4");
      try {
        probe.bind(bound, "0.0.0.0");
        await once(probe, "listening");
      } finally {
        probe.close();
      }
    } finally {
      server.close();
    }
  });

  it("refuses a session that was aborted before it started", async () => {
    const abort = new AbortController();
    const reason = new Error("gone");
    abort.abort(reason);
    const { session } = udp_session_to(9, abort.signal);
    await assert.rejects(Promise.resolve(nodeUdpProxy()(session)), reason);
  });

  it("releases the session when its socket fails", async () => {
    // Nothing listens here, so the host reports the port unreachable.
    const { socket: closed, port } = await bind_udp(() => {});
    closed.close();
    const { session, client } = udp_session_to(port);
    const proxied = Promise.resolve(nodeUdpProxy()(session));
    void proxied.catch(() => {});
    const writer = client.writable.getWriter();
    for (let i = 0; i < 3 && (await settled(proxied, 100)) === "pending"; i++) {
      await writer.write(encoder.encode("anyone?")).catch(() => {});
    }
    assert.equal(await settled(proxied), "rejected");
  });
});

describe("natNetwork", () => {
  it("keeps the host's loopback out of reach", async () => {
    const server = createServer();
    const port = await listen(server);
    const datagrams = createSocket("udp4").bind(port, "127.0.0.1");
    await once(datagrams, "listening");
    let reached = 0;
    server.on("connection", (socket) => (reached++, socket.destroy()));
    datagrams.on("message", () => reached++);
    const lan = natNetwork();
    try {
      const guest = rawPort(lan);
      const mac = [2, 0, 0, 0, 0, 0xee] as const;
      // An ARP request finds the gateway, 192.0.2.1.
      const arp = [0, 1, 8, 0, 6, 4, 0, 1, ...mac, 192, 0, 2, 9, 0, 0, 0, 0, 0, 0, 192, 0, 2, 1];
      await guest.send(ethernet(BROADCAST, mac, 0x0806, Uint8Array.from(arp)));
      const { source: gateway } = await guest.next();
      const send = (to: string, protocol: number, payload: Uint8Array) =>
        guest.send(ethernet(gateway, mac, 0x0800, ipv4("192.0.2.9", to, protocol, payload)));
      for (const [index, address] of ["127.0.0.1", "0.0.0.0"].entries()) {
        await send(address, 17, udp_datagram(1000 + index, port, encoder.encode("hello")));
        await send(address, 6, tcp_segment(1000 + index, port, 1, 0, SYN));
        const reply = await guest.next((frame) => frame.tcp !== undefined);
        assert.ok(reply.tcp!.flags & RST, `${address} answered`);
      }
      // Time for a datagram that got through to arrive.
      await delay(50);
      assert.equal(reached, 0);
    } finally {
      lan.close();
      server.close();
      datagrams.close();
    }
  });

  it("keeps the host's loopback out of reach over IPv6", async () => {
    let reached = 0;
    const server = createServer((socket) => (reached++, socket.destroy()));
    // Takes ::1, and 127.0.0.1 in both of its forms.
    server.listen(0, "::");
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    const datagrams = createSocket("udp6").bind(port, "::");
    await once(datagrams, "listening");
    datagrams.on("message", () => reached++);
    const lan = natNetwork();
    try {
      const mac = [2, 0, 0, 0, 0, 0xee] as const;
      const frames: Uint8Array[] = [];
      const guest = lan.addPort((frame) => void frames.push(frame));
      const send = (to: string, gateway: MacAddress, next: number, payload: Uint8Array) =>
        guest.send(ethernet(gateway, mac, 0x86dd, ipv6("fd00::9", to, next, payload)));
      // The router announces itself to a network it joins, or when asked.
      const ask = Uint8Array.of(133, 0, 0, 0, 0, 0, 0, 0);
      ask.set(ipv6_checksum("fe80::9", "ff02::2", 58, ask), 2);
      await guest.send(
        ethernet([0x33, 0x33, 0, 0, 0, 2], mac, 0x86dd, ipv6("fe80::9", "ff02::2", 58, ask)),
      );
      await delay(50);
      const announced = frames.find((frame) => frame[20] === 58 && frame[54] === 134);
      assert.ok(announced, "the router answers");
      const gateway = [...announced.subarray(6, 12)] as unknown as MacAddress;
      const addresses = ["::1", "::", "::ffff:127.0.0.1", "::ffff:127.9.9.9", "::ffff:0.0.0.0"];
      for (const [index, address] of addresses.entries()) {
        frames.length = 0;
        await send(address, gateway, 17, udp_datagram(1000 + index, port, encoder.encode("hi")));
        await send(address, gateway, 6, tcp_segment(1000 + index, port, 1, 0, SYN));
        await delay(50);
        const reply = frames.find((frame) => frame[20] === 6);
        assert.ok(reply && reply[54 + 13]! & RST, `${address} answered`);
      }
      assert.equal(reached, 0);
    } finally {
      lan.close();
      server.close();
      datagrams.close();
    }
  });
});
