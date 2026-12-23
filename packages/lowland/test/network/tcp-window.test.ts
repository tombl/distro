// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { test } from "node:test";
import { ethernetNetwork } from "../../src/network/ethernet.ts";
import { ipv4Host } from "../../src/network/ipv4.ts";
import type { EthernetNetwork } from "../../src/internal/ethernet.ts";
import { ACK, ethernet, FIN, ipv4, parse, rawPort, RST, settle, SYN, tcp } from "./wire.ts";

test("TCP survives loss, reordering and duplicates across sequence wrap and a closed window", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (let seed = 1; seed <= 12; seed++) {
    let state = seed;
    const random = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32;
    const reset = seed % 4 === 0;
    const data = Uint8Array.from(
      { length: 100000 + Math.floor(20000 * random()) },
      () => random() * 256,
    );
    const queue: (() => void)[] = [];
    let zero = false,
      lost_update = false,
      lost_final = false,
      closing = false;
    let drops = 0,
      duplicates = 0,
      reordered = 0;
    using network = ethernetNetwork();
    const link: EthernetNetwork = {
      ...network,
      addPort(receive) {
        return network.addPort((frame, source) => {
          const tcp = parse(frame).tcp;
          if (!tcp || tcp.flags & (SYN | RST)) return receive(frame, source);
          assert.ok(frame.length <= 1514);
          if (tcp.source_port === 80) {
            const window = new DataView(frame.buffer, frame.byteOffset).getUint16(48);
            if (!window) zero = true;
            else if (zero && !lost_update) {
              lost_update = true;
              return;
            }
            if (tcp.flags & FIN) closing = true;
          } else if (closing && !lost_final && tcp.flags === ACK) {
            lost_final = true;
            return;
          }
          if (tcp.payload.length && random() < 0.035) {
            drops++;
            return;
          }
          const deliver = () => void receive(frame, source);
          queue.push(deliver);
          if (random() < 0.08) {
            duplicates++;
            queue.push(deliver);
          }
          if (queue.length > 1 && random() < 0.12) {
            reordered++;
            queue.splice(queue.length - 2, 0, queue.pop()!);
          }
        });
      },
    };
    using a = ipv4Host(link, "192.0.2.1/24");
    using b = ipv4Host(link, "192.0.2.2/24");
    const isn = t.mock.method(crypto, "getRandomValues", (n: Uint32Array) => n.fill(0xfffff000));
    const read = Promise.withResolvers<void>();
    const result = Promise.withResolvers<Uint8Array>();
    b.listenTcp(80, async (session) => {
      const writer = session.writable.getWriter();
      await writer.write(Uint8Array.of(1));
      await read.promise;
      const bytes = new Uint8Array(await new Response(session.readable).arrayBuffer());
      await writer.write(bytes);
      await writer.close();
      result.resolve(bytes);
    });
    const client = await a.connect(b.address, { port: 80 });
    isn.mock.restore();
    const writer = client.writable.getWriter();
    const reply = new Response(client.readable).arrayBuffer();
    const sent = writer.write(data).then(() => writer.close());
    const complete = Promise.all([sent, reply, result.promise]);
    let done = false;
    void complete.then(
      () => (done = true),
      () => (done = true),
    );
    for (let step = 0; !done && step < 500; step++) {
      await settle();
      if (zero) {
        read.resolve();
        if (reset) client.close();
      }
      if (!queue.length) t.mock.timers.tick(200);
      for (const deliver of queue.splice(0)) deliver();
    }
    assert.ok(done, "stalled seed " + seed);
    assert.ok(zero && duplicates && reordered);
    if (reset) {
      await assert.rejects(complete, /reset/);
      await assert.rejects(sent, /reset/);
    } else {
      const [, response, received] = await complete;
      assert.ok(drops && lost_update && lost_final, "missing update or FIN " + seed);
      assert.deepEqual(received, data);
      assert.deepEqual(new Uint8Array(response), Uint8Array.from([1, ...data]));
    }
  }
});

test("SYN options bound the segments sent to an ordinary Ethernet peer", async () => {
  for (const [options, mss] of [
    [[], 536],
    [[1, 2, 4, 2, 0, 0, 0, 0], 512],
    [[2, 4, 32, 0], 1460],
    [[3, 0, 0, 0], 536],
  ] as const) {
    using lan = ethernetNetwork();
    const mac = [2, 0, 0, 0, 0, 1] as const;
    using host = ipv4Host(lan, "192.0.2.1/24", { macAddress: mac });
    const peer = rawPort(lan);
    host.listenTcp(80, (session) => session.writable.getWriter().write(new Uint8Array(4000)));
    function send(packet: Uint8Array) {
      return peer.send(
        ethernet(mac, [2, 0, 0, 0, 0, 2], 0x0800, ipv4("192.0.2.2", host.address, 6, packet)),
      );
    }
    const syn = tcp(4000, 80, 100, 0, SYN, Uint8Array.from(options));
    syn[12] = (syn.length / 4) << 4;
    await send(syn);
    const reply = (await peer.next()).tcp!;
    await send(tcp(4000, 80, 101, reply.sequence + 1, ACK));
    const first = (await peer.next()).tcp!;
    assert.equal(first.payload.length, mss);
    assert.equal((await peer.next()).tcp!.sequence, (first.sequence + mss) >>> 0);
  }
});
