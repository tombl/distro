import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type AddressInfo, type Socket } from "node:net";
import { guest_test, type TestGuest } from "../../test/guest.ts";
import { collect, connect_with_retry, pattern_bytes } from "../../test/helpers.ts";
import { lossy_network, type Fate, type Segment } from "../../test/lossy.ts";

const decoder = new TextDecoder();
let fate: (segment: Segment) => Fate = () => undefined;

/** The nth connection from now on has something happen to its nth segment. */
function once_per_connection(what: Fate) {
  const seen = new Map<string, { nth: number; segments: number }>();
  fate = ({ connection }) => {
    const state = seen.get(connection) ?? { nth: seen.size, segments: 0 };
    seen.set(connection, state);
    return state.segments++ === state.nth ? what : undefined;
  };
}

async function run(guest: TestGuest, script: string) {
  const { stdout } = await guest.run(["sh", "-c", script]);
  return decoder.decode(stdout);
}

async function listen(serve: (socket: Socket) => void, on = 0) {
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    socket.on("error", () => {});
    serve(socket);
  });
  server.listen(on, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  return Object.assign(server, { port });
}

// Each conversation below takes 13 segments, so every one of them has its turn.
const connections = 16;

guest_test(
  "TCP on a bad link",
  async (t, fixture) => {
    const guest = await fixture.spawn();
    // Both servers speak first, then echo.
    await guest.spawn(["tcpsvd", "-b", "99", "-c", "99", "0", "90", "sh", "-c", "echo hi; cat"]);
    await connect_with_retry(() => guest.network.connect({ port: 90 })).then((c) => c.close());
    const server = await listen((socket) => {
      socket.write("hi\n");
      socket.pipe(socket);
    });

    async function echo(data: Uint8Array) {
      const connection = await guest.network.connect({ port: 90 });
      const received = collect(connection.readable);
      const writer = connection.writable.getWriter();
      await writer.write(data);
      await writer.close();
      return (await received).subarray(3);
    }

    for (const what of ["lost", "repeated", "late"] as const) {
      await t.test(`any one segment is ${what}`, async () => {
        once_per_connection(what);
        const data = new TextEncoder().encode("ping");
        const from_host = await Promise.all(Array.from({ length: connections }, () => echo(data)));
        assert.deepEqual(
          from_host,
          Array.from({ length: connections }, () => data),
        );

        once_per_connection(what);
        const from_guest = await run(
          guest,
          `for i in $(seq ${connections}); do
             echo ping | nc ${fixture.network.gateway} ${server.port} > /tmp/$i &
           done
           wait; for i in $(seq ${connections}); do cat /tmp/$i; done`,
        );
        assert.equal(from_guest, "hi\nping\n".repeat(connections));
      });
    }

    await t.test("every tenth segment is lost", async () => {
      let segments = 0;
      fate = () => (++segments % 10 === 0 ? "lost" : undefined);
      const data = pattern_bytes(64 * 1024);
      assert.deepEqual(await echo(data), data);
    });

    await t.test("one of many segments on their way is lost", async () => {
      const data = pattern_bytes(64 * 1024);
      for (const mtu of [1500, 600]) {
        await run(guest, `ifconfig eth0 mtu ${mtu}`);
        const largest = { to_guest: 0, to_host: 0 };
        let unanswered = 0;
        let most = 0;
        let lost = 0;
        fate = ({ to_guest, length }) => {
          const direction = to_guest ? "to_guest" : "to_host";
          largest[direction] = Math.max(largest[direction], length);
          unanswered = to_guest ? unanswered + 1 : 0;
          most = Math.max(most, unanswered);
          if (unanswered !== 5 || lost > 0) return;
          lost++;
          return "lost";
        };
        assert.deepEqual(await echo(data), data);
        // The headers take 40 bytes.
        assert.deepEqual(largest, { to_guest: mtu - 40, to_host: mtu - 40 });
        assert.equal(lost, 1);
        assert.ok(most >= 10, `the host sent ${most} segments before it waited`);
      }
      await run(guest, "ifconfig eth0 mtu 1500");
    });

    await t.test("the news that there is room again is lost", async () => {
      const length = 256 * 1024;
      let lost = 0;
      /** Resolves once there is no room. */
      const lose_news = (for_guest: boolean) => {
        const full = Promise.withResolvers<void>();
        let closed = false;
        fate = ({ to_guest, window }) => {
          if (to_guest !== for_guest) return;
          if (closed && window > 0) {
            fate = () => undefined;
            lost++;
            return "lost";
          }
          closed = window === 0;
          if (closed) full.resolve();
        };
        return full.promise;
      };

      await guest.spawn(["/tmp/network-test", "listen", "tcp", "91", String(length)]);
      const from_guest = await connect_with_retry(() => guest.network.connect({ port: 91 }));
      await lose_news(true);
      assert.deepEqual(await collect(from_guest.readable), pattern_bytes(length));
      from_guest.close();

      await run(guest, "echo 4096 8192 8192 > /proc/sys/net/ipv4/tcp_rmem");
      const receive = ["/tmp/network-test", "receive", "tcp", "92", String(length), "1"];
      const receiver = await guest.spawn(receive);
      const to_guest = await connect_with_retry(() => guest.network.connect({ port: 92 }));
      void lose_news(false);
      const lose = fate;
      let room = Infinity; // Until the guest says.
      let least_room = 0;
      fate = (segment) => {
        room = segment.to_guest ? room - segment.length : segment.window;
        least_room = Math.min(least_room, room);
        return lose(segment);
      };
      const writer = to_guest.writable.getWriter();
      await writer.write(pattern_bytes(length));
      await writer.close();
      assert.equal((await receiver.status).code, 0);
      assert.equal(lost, 2);
      assert.equal(least_room, 0, "the host sent more than the guest had room for");
    });

    await t.test("the host's reset is lost", async () => {
      fate = ({ to_guest, reset }) => {
        if (!to_guest || !reset) return;
        fate = () => undefined;
        return "lost";
      };
      const resetting = await listen((socket) => socket.resetAndDestroy());
      const client = `nc ${fixture.network.gateway} ${resetting.port}`;
      // What the guest sends next finds no connection.
      const result = await run(guest, `(sleep 0.5; echo; sleep 1) | timeout 5 ${client}; echo $?`);
      assert.equal(result, "1\n");
      resetting.close();
    });

    await t.test("the guest still has an old connection on the same ports", async () => {
      // The host's next connection comes from the port after this one. Have the
      // guest connect to that port first, from the one it will listen on.
      let port: number;
      let old: Awaited<ReturnType<typeof listen>> | undefined;
      const accepted = Promise.withResolvers<Socket>();
      do {
        const connection = await guest.network.connect({ port: 90 });
        port = connection.localAddr.port + 1;
        connection.close();
        old = await listen(accepted.resolve, port).catch(() => undefined);
      } while (!old);
      const client = await guest.spawn(["nc", "-p", "95", fixture.network.gateway, String(port)]);
      const socket = await accepted.promise;
      // Once the guest has received something, it is connected.
      socket.write("old");
      await client.stdout.getReader().read();

      const lost = Promise.withResolvers<void>();
      fate = ({ to_guest, reset }) => {
        if (!to_guest || !reset) return;
        fate = () => undefined;
        lost.resolve();
        return "lost";
      };
      socket.resetAndDestroy();
      await lost.promise;
      old.close();

      await guest.spawn(["tcpsvd", "0", "95", "echo", "new"]);
      await run(guest, "until netstat -ltn | grep -q :95; do sleep 0.1; done");
      const connection = await guest.network.connect({ port: 95 });
      assert.equal(connection.localAddr.port, port);
      assert.equal(decoder.decode(await collect(connection.readable)), "new\n");
    });

    server.close();
  },
  lossy_network((segment) => fate(segment)),
);
