// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot_server, crowd, reader } from "../../../../test/pkgs/network.ts";
import type { TcpSession } from "../../../network/index.ts";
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

/** Answers questions like {@link question}, with one address or none. */
async function dns_over_tcp(session: TcpSession, resolve: (name: string) => string[]) {
  const source = reader(session);
  const writer = session.writable.getWriter();
  while (!(await source.ended())) {
    const [high, low] = await source.bytes(2);
    const asked = await source.bytes((high! << 8) | low!);
    const labels = [];
    let at = 12;
    for (let length; (length = asked[at]!) > 0; at += length + 1)
      labels.push(new TextDecoder().decode(asked.slice(at + 1, at + 1 + length)));
    const [address] = resolve(labels.join("."));
    // The question ends with its type and class.
    const reply = Array.from(asked.slice(0, at + 5));
    // A response from a server that recurses, with these counts of records.
    reply.splice(2, 10, 0x81, 0x80, 0, 1, 0, address ? 1 : 0, 0, 0, 0, 0);
    // The name is a pointer to the question's. The record holds for a minute.
    if (address)
      reply.push(0xc0, 12, 0, A, 0, 1, 0, 0, 0, 60, 0, 4, ...address.split(".").map(Number));
    await writer.write(Uint8Array.from([reply.length >> 8, reply.length, ...reply]));
  }
  await writer.close();
}

async function start(t: TestContext) {
  const { options } = await fixture(t);
  const forwarded: string[] = [];
  const resolve = (name: string) => {
    forwarded.push(name);
    return name === "outside.test" ? ["203.0.113.5"] : [];
  };
  const guest = await boot_server(t, lib.install(busybox(), dnsmasq()), options, {
    resolve,
    // The network's own server only has UDP, and dnsmasq asks over TCP for a
    // client that did.
    outside: { 53: (session) => dns_over_tcp(session, resolve) },
  });
  await guest.fs.writeTextFile("/tmp/hosts", "192.0.2.10 host.test\n");
  await guest.fs.writeTextFile("/tmp/dnsmasq.conf", CONFIG);
  const server = await guest.serve(["dnsmasq", "-k", "-C", "/tmp/dnsmasq.conf"], 53);

  const udp = async () => {
    const connection = await guest.network.connect({ port: 53, transport: "udp" });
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
    assert.equal(await client.ask(5, "missing.test"), 0);
    await client.close();
  }
  // What it learned over UDP it still knew over TCP, except that a name has no
  // address: this server doesn't say how long that holds.
  assert.deepEqual(forwarded, ["outside.test", "missing.test", "missing.test"]);

  // SIGHUP reads the hosts again.
  await guest.fs.writeTextFile("/tmp/hosts", "192.0.2.11 host.test\n");
  server.kill("SIGHUP");
  const client = await udp();
  while ((await client.ask(6, "host.test")) !== "192.0.2.11") t.signal.throwIfAborted();
  server.kill("SIGTERM");
  assert.equal((await server.status).code, 0);
});

test("dnsmasq runs a script for its leases", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot_server(t, lib.install(busybox(), dnsmasq()), options);
  await guest.sh(`
    cat >/tmp/script <<'END'
#!/bin/sh
echo "$@" "$DNSMASQ_LEASE_EXPIRES" >>/tmp/ran
END
    chmod +x /tmp/script
    echo "2000000000 02:00:00:00:00:07 192.0.2.7 seven *" >/tmp/leases`);
  const server = await guest.serve(
    [
      "dnsmasq",
      "--conf-file=/dev/null",
      "--dhcp-range=192.0.2.5,192.0.2.9",
      "--dhcp-leasefile=/tmp/leases",
      "--dhcp-script=/tmp/script",
      "--dhcp-scriptuser=root",
    ],
    53,
  );
  await guest.sh("until [ -s /tmp/ran ]; do sleep 0.1; done");
  assert.equal(
    await guest.fs.readTextFile("/tmp/ran"),
    "old 02:00:00:00:00:07 192.0.2.7 seven 2000000000\n",
  );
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
