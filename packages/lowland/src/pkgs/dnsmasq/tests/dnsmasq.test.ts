// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { bootServer, crowd, reader } from "../../../../test/pkgs/network.ts";
import { dnsServer } from "../../../network/index.ts";
import { busybox, dnsmasq, lib } from "../../index.ts";

const CONFIG = `
no-resolv
no-hosts
addn-hosts=/tmp/hosts
address=/wild.test/192.0.2.77
txt-record=note.test,"some text"
# A server outside the guest.
server=192.0.2.1
# 20 unless set. Each is a process.
max-tcp-connections=60
`;

const A = 1;
const TXT = 16;

/** A DNS question. */
function question(id: number, name: string, type = A) {
  const labels = name
    .split(".")
    .flatMap((label) => [label.length, ...new TextEncoder().encode(label)]);
  return Uint8Array.from([id >> 8, id, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, ...labels, 0, 0, type, 0, 1]);
}

/** The only record in an answer to `asked`, or its error code if there is none. */
function answer(asked: Uint8Array, reply: Uint8Array): string | number {
  assert.deepEqual(reply.slice(0, 2), asked.slice(0, 2));
  const count = (reply[6]! << 8) | reply[7]!;
  if (count === 0) return reply[3]! & 15;
  // The record follows the question: a pointer to the name, its type, class,
  // lifetime and length.
  const data = reply.slice(asked.length + 12);
  if (reply[asked.length + 3] === TXT) return new TextDecoder().decode(data.slice(1, 1 + data[0]!));
  return data.slice(0, 4).join(".");
}

async function start(t: TestContext) {
  const { options } = await fixture(t);
  const guest = await bootServer(t, lib.install(busybox(), dnsmasq()), options);
  const forwarded: string[] = [];
  const upstream = dnsServer(guest.router, (name) => {
    forwarded.push(name);
    return name === "outside.test" ? [{ type: "A", data: "203.0.113.5" }] : undefined;
  });
  t.after(() => upstream[Symbol.dispose]());
  await guest.fs.writeTextFile("/tmp/hosts", "192.0.2.10 host.test\n");
  await guest.fs.writeTextFile("/tmp/dnsmasq.conf", CONFIG);
  const server = await guest.serve(["dnsmasq", "-k", "-C", "/tmp/dnsmasq.conf"], 53);

  const udp = async () => {
    const connection = await guest.router.connect(guest.address, { port: 53, transport: "udp" });
    const source = connection.readable.getReader();
    const writer = connection.writable.getWriter();
    return {
      async ask(id: number, name: string, type?: number) {
        const asked = question(id, name, type);
        await writer.write(asked);
        return answer(asked, (await source.read()).value!);
      },
      close: () => connection.close(),
    };
  };
  const tcp = async () => {
    const connection = await guest.connect(53);
    const source = reader(connection);
    const writer = connection.writable.getWriter();
    return {
      async ask(id: number, name: string, type?: number) {
        const asked = question(id, name, type);
        await writer.write(Uint8Array.from([0, asked.length, ...asked]));
        const [high, low] = await source.bytes(2);
        return answer(asked, await source.bytes((high! << 8) | low!));
      },
      close: () => writer.close(),
    };
  };
  return { guest, server, udp, tcp, forwarded };
}

test("dnsmasq answers from its files, and from a server outside the guest", async (t) => {
  const { guest, server, udp, tcp, forwarded } = await start(t);
  for (const connect of [udp, tcp]) {
    const client = await connect();
    assert.equal(await client.ask(1, "host.test"), "192.0.2.10");
    assert.equal(await client.ask(2, "any.wild.test"), "192.0.2.77");
    assert.equal(await client.ask(3, "note.test", TXT), "some text");
    assert.equal(await client.ask(4, "outside.test"), "203.0.113.5");
    assert.equal(await client.ask(5, "missing.test"), 3);
    await client.close();
  }
  // What it learned over UDP it still knew over TCP, except that a name is
  // missing: this server doesn't say how long that holds.
  assert.deepEqual(forwarded, ["outside.test", "missing.test", "missing.test"]);

  // SIGHUP reads the hosts again.
  await guest.fs.writeTextFile("/tmp/hosts", "192.0.2.11 host.test\n");
  server.kill("SIGHUP");
  const client = await udp();
  while ((await client.ask(6, "host.test")) !== "192.0.2.11") t.signal.throwIfAborted();
  server.kill("SIGTERM");
  assert.equal((await server.status).code, 0);
});

for (const protocol of ["udp", "tcp"] as const) {
  test(`dnsmasq answers 50 clients at once over ${protocol}`, async (t) => {
    const system = await start(t);
    const time = await crowd(50, async (id, meet) => {
      const client = await system[protocol]();
      for (let round = 0; round < 20; round++) {
        assert.equal(await client.ask(round * 64 + id, `c${id}.wild.test`), "192.0.2.77");
        if (round === 0) await meet();
        assert.equal(await client.ask(round * 64 + id, "outside.test"), "203.0.113.5");
      }
      await client.close();
    });
    t.diagnostic(`2000 questions in ${Math.round(time)} ms`);
  });
}
