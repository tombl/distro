// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { createServer, type AddressInfo } from "node:net";
import type { TestGuest } from "./fixture.ts";
import { network_test_case } from "./network-fixture.ts";
import { collect, connect_with_retry, pattern_bytes } from "./helpers.ts";
import { TcpFrameGate, type TcpFrame } from "./tcp-frame-gate.ts";

const gate = new TcpFrameGate();

async function wait_for_listener(guest: TestGuest, port: number) {
  const local = `:${port.toString(16).toUpperCase().padStart(4, "0")}`;
  for (let attempt = 0; attempt < 500; attempt++) {
    const table = await guest.fs.readTextFile("/proc/net/tcp");
    const listening = table.split("\n").some((line) => {
      const fields = line.trim().split(/\s+/);
      return fields[1]?.endsWith(local) && fields[3] === "0A";
    });
    if (listening) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`guest port ${port} is not listening`);
}

async function wait_for_frames(matches: (frame: TcpFrame) => boolean, count: number) {
  const deadline = performance.now() + 5_000;
  while (performance.now() < deadline) {
    if (gate.frames.filter(matches).length >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(
    `expected ${count} matching TCP frames, saw ${gate.frames.filter(matches).length}`,
  );
}

network_test_case(
  "TCP packet loss",
  async (t, fixture) => {
    const guest = await fixture.spawn();

    await t.test("sends each segment once when nothing is lost", async () => {
      const port = 12014;
      const server = await guest.spawn(["/tmp/network-test", "listen", "tcp", String(port)]);
      const server_output = collect(server.stdout);
      const server_error = collect(server.stderr);
      await wait_for_listener(guest, port);
      gate.reset();
      const connection = await fixture.router.connect(guest.address, { port });
      const writer = connection.writable.getWriter();
      await writer.write(new TextEncoder().encode("no loss"));
      await writer.close();
      assert.equal(new TextDecoder().decode(await collect(connection.readable)), "no loss");
      assert.deepEqual(await server.status, { success: true, code: 0, signal: null });
      assert.equal((await server_output).byteLength, 0);
      assert.equal((await server_error).byteLength, 0);
      const sent = gate.frames.filter(
        (frame) =>
          frame.destinationPort === port && (frame.flags & 0x03 || frame.payload.byteLength),
      );
      assert.deepEqual(
        sent.map((frame) => [frame.flags & 0x03, frame.payload.byteLength]),
        [
          [0x02, 0],
          [0, 7],
          [0x01, 0],
        ],
      );
      assert.equal(gate.dropped.length, 0);
    });

    await t.test("resends a dropped SYN with the original sequence number", async () => {
      const port = 12010;
      const server = await guest.spawn(["/tmp/network-test", "listen", "tcp", String(port)]);
      const server_output = collect(server.stdout);
      const server_error = collect(server.stderr);
      await wait_for_listener(guest, port);
      gate.reset();
      const syn = (frame: TcpFrame) => frame.destinationPort === port && frame.flags === 0x02;
      gate.dropNext(syn);
      const connection = await fixture.router.connect(guest.address, { port });
      assert.equal(gate.dropped.length, 1);
      const syns = gate.frames.filter(syn);
      assert.ok(syns.length >= 2);
      assert.equal(syns[1]!.sequence, syns[0]!.sequence);
      const writer = connection.writable.getWriter();
      await writer.write(new TextEncoder().encode("retried SYN"));
      await writer.close();
      assert.equal(new TextDecoder().decode(await collect(connection.readable)), "retried SYN");
      assert.deepEqual(await server.status, { success: true, code: 0, signal: null });
      assert.equal((await server_output).byteLength, 0);
      assert.equal((await server_error).byteLength, 0);
    });

    await t.test(
      "resends dropped data and FIN without changing their bytes or sequence",
      async () => {
        const port = 12011;
        const server = await guest.spawn(["/tmp/network-test", "listen", "tcp", String(port)]);
        const server_output = collect(server.stdout);
        const server_error = collect(server.stderr);
        const connection = await connect_with_retry(() =>
          fixture.router.connect(guest.address, { port }),
        );
        const echoed = collect(connection.readable);
        const writer = connection.writable.getWriter();
        const payload = pattern_bytes(1000);
        gate.reset();
        const data = (frame: TcpFrame) =>
          frame.destinationPort === port && frame.payload.byteLength > 0;
        gate.dropNext(data);
        await writer.write(payload);
        assert.equal(gate.dropped.length, 1);
        const writes = gate.frames.filter(data);
        assert.ok(writes.length >= 2);
        assert.equal(writes[1]!.sequence, writes[0]!.sequence);
        assert.deepEqual(writes[1]!.payload, writes[0]!.payload);

        gate.reset();
        const fin = (frame: TcpFrame) =>
          frame.destinationPort === port && (frame.flags & 0x01) !== 0;
        gate.dropNext(fin);
        await writer.close();
        assert.equal(gate.dropped.length, 1);
        const fins = gate.frames.filter(fin);
        assert.ok(fins.length >= 2);
        assert.equal(fins[1]!.sequence, fins[0]!.sequence);
        assert.deepEqual(await echoed, payload);
        assert.deepEqual(await server.status, { success: true, code: 0, signal: null });
        assert.equal((await server_output).byteLength, 0);
        assert.equal((await server_error).byteLength, 0);
      },
    );

    await t.test("resends data when its ACK is dropped", async () => {
      const port = 12013;
      const server = await guest.spawn([
        "/tmp/network-test",
        "receive",
        "tcp",
        String(port),
        "1000",
        "1",
      ]);
      const server_output = collect(server.stdout);
      const server_error = collect(server.stderr);
      const connection = await connect_with_retry(() =>
        fixture.router.connect(guest.address, { port }),
      );
      const writer = connection.writable.getWriter();
      const payload = pattern_bytes(1000);
      gate.reset();
      const data_ack = (frame: TcpFrame) =>
        frame.sourcePort === port && frame.flags === 0x10 && frame.payload.byteLength === 0;
      const data = (frame: TcpFrame) =>
        frame.destinationPort === port && frame.payload.byteLength > 0;
      gate.dropNext(data_ack);
      await writer.write(payload);
      assert.equal(gate.dropped.length, 1);
      const writes = gate.frames.filter(data);
      assert.ok(writes.length >= 2);
      assert.equal(writes[1]!.sequence, writes[0]!.sequence);
      await writer.close();
      assert.deepEqual(await server.status, { success: true, code: 0, signal: null });
      assert.equal((await server_output).byteLength, 0);
      assert.equal((await server_error).byteLength, 0);
    });

    await t.test("recovers from lost receive window updates", async () => {
      const port = 12015;
      const length = 128 * 1024;
      const server = await guest.spawn([
        "/tmp/network-test",
        "receive",
        "tcp",
        String(port),
        String(length),
        "stdin",
      ]);
      const server_output = collect(server.stdout);
      const server_error = collect(server.stderr);
      await wait_for_listener(guest, port);
      gate.reset();
      const connection = await fixture.router.connect(guest.address, { port });
      const writer = connection.writable.getWriter();
      const ack = (frame: TcpFrame) => frame.sourcePort === port && frame.flags === 0x10;
      const writing = writer.write(pattern_bytes(length));
      // A failed assertion tears down the VM and may then reject the write.
      void writing.catch(() => {});
      await wait_for_frames((frame) => ack(frame) && frame.window === 0, 1);
      // Keep the guest blocked until the sender has actually filled the
      // window. A single read can then generate several window updates.
      let probe: TcpFrame | undefined;
      gate.dropUntil(
        (frame) => ack(frame) && frame.window > 0,
        (frame) => {
          if (gate.dropped.length === 0 || frame.destinationPort !== port || frame.flags !== 0x10)
            return false;
          probe = frame;
          return true;
        },
      );
      const ready = server.stdin.getWriter();
      await ready.write(Uint8Array.of(1));
      await ready.close();
      await wait_for_frames((frame) => frame === probe, 1);
      assert.ok(probe);
      assert.equal(probe.payload.byteLength, 0);
      assert.equal((probe.sequence + 1) >>> 0, gate.dropped[0]!.acknowledgement);
      await writing;
      await writer.close();
      assert.deepEqual(await server.status, { success: true, code: 0, signal: null });
      assert.equal((await server_output).byteLength, 0);
      assert.equal((await server_error).byteLength, 0);
    });

    await t.test("never withdraws the window it offered an accepted connection", async () => {
      const port = 12016;
      const length = 256 * 1024;
      gate.reset();
      const from_host = (frame: TcpFrame) => frame.sourcePort === port;
      const received = Promise.withResolvers<number>();
      using _listener = fixture.router.listenTcp(port, async ({ readable, writable }) => {
        try {
          const reader = readable.getReader();
          let total = (await reader.read()).value!.byteLength;
          // Idle until too little of the window is left for a full segment.
          await wait_for_frames((frame) => from_host(frame) && frame.window < 1460, 1);
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            total += value.byteLength;
          }
          await writable.close();
          received.resolve(total);
        } catch (error) {
          received.reject(error);
        }
      });
      const sender = await guest.run([
        "/bin/sh",
        "-c",
        `head -c ${length} /dev/zero | nc ${fixture.router.address} ${port}`,
      ]);
      assert.deepEqual(sender.status, { success: true, code: 0, signal: null });
      assert.equal(await received.promise, length);
      // Pulling the right edge back would drop segments already in flight.
      const frames = gate.frames.filter(from_host);
      const start = frames[0]!.acknowledgement;
      let edge = 0;
      for (const frame of frames) {
        const next = ((frame.acknowledgement - start) >>> 0) + frame.window;
        assert.ok(next >= edge, `the window moved back from ${edge} to ${next}`);
        edge = next;
      }
    });

    await t.test("answers a repeated SYN-ACK after the handshake ACK is dropped", async () => {
      const port = 12012;
      const server = await guest.spawn(["/tmp/network-test", "listen", "tcp", String(port)]);
      const server_output = collect(server.stdout);
      const server_error = collect(server.stderr);
      await wait_for_listener(guest, port);
      gate.reset();
      const pure_ack = (frame: TcpFrame) =>
        frame.destinationPort === port && frame.flags === 0x10 && frame.payload.byteLength === 0;
      const syn_ack = (frame: TcpFrame) => frame.sourcePort === port && frame.flags === 0x12;
      gate.dropNext(pure_ack);
      const connection = await fixture.router.connect(guest.address, { port });
      assert.equal(gate.dropped.length, 1);
      await wait_for_frames(syn_ack, 2);
      await wait_for_frames(pure_ack, 2);
      const acks = gate.frames.filter(pure_ack);
      assert.equal(acks[1]!.sequence, acks[0]!.sequence);
      assert.equal(acks[1]!.acknowledgement, acks[0]!.acknowledgement);
      const writer = connection.writable.getWriter();
      await writer.write(new TextEncoder().encode("retried ACK"));
      await writer.close();
      assert.equal(new TextDecoder().decode(await collect(connection.readable)), "retried ACK");
      assert.deepEqual(await server.status, { success: true, code: 0, signal: null });
      assert.equal((await server_output).byteLength, 0);
      assert.equal((await server_error).byteLength, 0);
    });

    await t.test("resends a dropped SYN-ACK to a guest-initiated connection", async () => {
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
      const port = (listener.address() as AddressInfo).port;
      try {
        gate.reset();
        const syn_ack = (frame: TcpFrame) => frame.sourcePort === port && frame.flags === 0x12;
        gate.dropNext(syn_ack);
        const outbound = await guest.spawn([
          "/tmp/network-test",
          "connect",
          fixture.router.address,
          String(port),
          "retried SYN-ACK",
        ]);
        const [output, error, status] = await Promise.all([
          collect(outbound.stdout),
          collect(outbound.stderr),
          outbound.status,
        ]);
        await host_echo;
        assert.equal(gate.dropped.length, 1);
        const syn_acks = gate.frames.filter(syn_ack);
        assert.ok(syn_acks.length >= 2);
        assert.equal(syn_acks[1]!.sequence, syn_acks[0]!.sequence);
        assert.equal(new TextDecoder().decode(output), "retried SYN-ACK");
        assert.equal(error.byteLength, 0);
        assert.deepEqual(status, { success: true, code: 0, signal: null });
      } finally {
        listener.close();
        await host_echo.catch(() => undefined);
      }
    });
  },
  (lan) => gate.wrap(lan),
);
