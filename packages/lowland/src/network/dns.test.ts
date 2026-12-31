// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout } from "node:timers/promises";
import { read_artifact } from "../../test/artifact.ts";
import { network_test } from "../../test/disks.ts";
import { boot_system } from "../../test/guest.ts";
import { collect } from "../../test/helpers.ts";
import { guestAgent } from "../guest/index.ts";
import { dns_server } from "./dns.ts";
import { createNetwork, type DnsRecord, type DnsResolver } from "./index.ts";
import type { TcpHandler } from "./tcp.ts";
import type { UdpHandler } from "./udp.ts";

/** Runs commands in a guest, all at once, and returns what each printed. */
async function run_all<Name extends string>(resolver: DnsResolver, commands: Record<Name, string>) {
  const network = createNetwork({
    connectTcp() {
      throw new Error("only DNS works here");
    },
    resolveDns: resolver,
  });
  const agent = guestAgent();
  const { machine, guest } = await boot_system([network.attach(agent)], agent);
  try {
    await guest.fs.writeFile("/tmp/network-test", await read_artifact(network_test));
    await guest.fs.chmod("/tmp/network-test", 0o755);
    const results = Object.entries<string>(commands).map(async ([name, command]) => {
      const { stdout } = await guest.run(["sh", "-c", `cd /tmp; ${command} 2>&1`]);
      return [name, new TextDecoder().decode(stdout).trim()];
    });
    return Object.fromEntries(await Promise.all(results)) as Record<Name, string>;
  } finally {
    network.close();
    machine.close();
    await machine.closed;
  }
}

test("musl's resolver gets every kind of answer", async () => {
  const many = Array.from({ length: 40 }, (_, index) => `10.0.0.${index}`);
  const a = (...addresses: string[]) => addresses.map((data) => ({ type: "A", data }) as const);
  const both_asked = Promise.withResolvers<void>();
  const asked = new Set<string>();

  const results = await run_all(
    async (name) => {
      asked.add(name);
      switch (name) {
        case "ipv4.example":
          return a("10.0.0.1");
        case "dual.example":
          return [...a("10.0.0.1"), { type: "AAAA", data: "2001:db8::a:1" }];
        case "throws.example":
          throw new Error("the name server is down");
        case "slow.example":
          // musl asks again after 2.5 seconds.
          await setTimeout(2600);
          return a("10.0.0.2");
        case "first.example":
        case "second.example":
          // Neither gets an answer before both have asked.
          if (asked.has("first.example") && asked.has("second.example")) both_asked.resolve();
          await both_asked.promise;
          return a(name === "first.example" ? "10.0.0.3" : "10.0.0.4");
        case "many.example":
          return a(...many);
      }
    },
    {
      ipv4: "./network-test resolve ipv4.example",
      ipv4_only: "./network-test resolve6 ipv4.example",
      dual: "./network-test resolve6 dual.example",
      missing: "./network-test resolve missing.example",
      missing6: "./network-test resolve6 missing.example",
      throws: "./network-test resolve throws.example",
      slow: "./network-test resolve slow.example",
      first: "./network-test resolve first.example",
      second: "./network-test resolve second.example",
      many: "./network-test resolve many.example",
    },
  );

  assert.equal(results.ipv4, "10.0.0.1");
  // The name exists, so this is not "Name does not resolve".
  assert.equal(results.ipv4_only, "Name has no usable address");
  assert.equal(results.dual, "2001:db8::a:1");
  // Without an answer, musl waits 5 seconds and then says "Try again".
  assert.equal(results.missing, "Name does not resolve");
  assert.equal(results.missing6, "Name does not resolve");
  assert.equal(results.throws, "Try again");
  assert.equal(results.slow, "10.0.0.2");
  assert.equal(results.first, "10.0.0.3");
  assert.equal(results.second, "10.0.0.4");
  // These don't fit in a datagram, so musl asks for them over TCP.
  assert.deepEqual(new Set(results.many.split("\n")), new Set(many));
});

test("a guest reads every type of record", async () => {
  const records: DnsRecord[] = [
    { type: "CNAME", data: "alias.example" },
    { type: "MX", data: { priority: 10, exchange: "mail.example" } },
    { type: "NS", data: "ns.example." },
    { type: "PTR", data: "host.example" },
    { type: "SRV", data: { priority: 1, weight: 2, port: 443, name: "srv.example" } },
    { type: "TXT", data: ["some text"] },
  ];
  // The resolver ignores the type: the server picks the right records.
  const results = await run_all(() => records, {
    cname: "nslookup -type=cname all.example",
    mx: "nslookup -type=mx all.example",
    ns: "nslookup -type=ns all.example",
    ptr: "nslookup -type=ptr all.example",
    srv: "nslookup -type=srv all.example",
    txt: "nslookup -type=txt all.example",
  });
  assert.match(results.cname, /canonical name = alias\.example$/);
  assert.match(results.mx, /mail exchanger = 10 mail\.example$/);
  assert.match(results.ns, /nameserver = ns\.example$/);
  assert.match(results.ptr, /name = host\.example$/);
  assert.match(results.srv, /service = 1 2 443 srv\.example$/);
  assert.match(results.txt, /text = "some text"$/);
});

/** Asks for the records of a.b. */
function query(type: number, id = 0) {
  const header = [0, id, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0]; // ID, flags, one question
  const name = [1, 97, 1, 98, 0];
  return Uint8Array.from([header, name, 0, type, 0, 1].flat());
}

test("answers malformed queries and invalid records with an error", async () => {
  let handler!: UdpHandler;
  const resolver: DnsResolver = (_name, type) => {
    if (type === "AAAA") return [{ type, data: "::1]/" }];
    if (type === "TXT") return [{ type, data: ["x".repeat(256)] }];
    if (type === "MX") return [{ type, data: { priority: 0x10000, exchange: "a" } }];
    if (type === "SRV") return [{ type, data: { priority: 0, weight: 0, port: -1, name: "a" } }];
    if (type === "CNAME") return [{ type, data: "a..b" }];
    return [{ type: "A", data: "10.0.0.256" }];
  };
  dns_server({ bind_udp: (_port, bound) => (handler = bound), listen_tcp() {} }, resolver);

  /** Resolves to the answer's response code, or undefined without an answer. */
  const ask = async (query: Uint8Array) => {
    let code: number | undefined;
    await handler(query, async (answer) => void (code = answer[3]! & 0xf));
    return code;
  };
  const changed = (index: number, value: number) => query(1).with(index, value);

  for (const type of [1, 5, 15, 16, 28, 33]) {
    assert.equal(await ask(query(type)), 2, `type ${type}`);
  }
  assert.equal(await ask(query(65)), 0, "a type that DnsRecord doesn't have");
  assert.equal(await ask(query(1).subarray(0, -2)), 1, "a truncated question");
  assert.equal(await ask(changed(12, 0xc0)), 1, "a compressed name");
  assert.equal(await ask(changed(5, 2)), 1, "two questions");
  assert.equal(await ask(changed(2, 0x28)), 4, "an update");
  assert.equal(await ask(changed(2, 0x80)), undefined, "an answer");
  assert.equal(await ask(new Uint8Array(5)), undefined, "less than a header");
});

test("answers several queries on one TCP connection, however they are split", async () => {
  let handler!: TcpHandler;
  const records = Array.from({ length: 100 }, () => ({ type: "A", data: "10.0.0.1" }) as const);
  dns_server({ bind_udp() {}, listen_tcp: (_port, bound) => (handler = bound) }, () => records);
  const messages = [1, 2].flatMap((id) => [0, query(1).byteLength, ...query(1, id)]);
  const pieces = [messages.slice(0, 1), messages.slice(1, 9), messages.slice(9)];
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const [received] = await Promise.all([
    collect(readable),
    handler({
      target: { hostname: "192.0.2.1", port: 53 },
      readable: new ReadableStream({
        start(controller) {
          for (const piece of pieces) controller.enqueue(Uint8Array.from(piece));
          controller.close();
        },
      }),
      writable,
      signal: new AbortController().signal,
    }),
  ]);
  // Each answer has its length, the header, the question and 100 records of 16 bytes.
  const size = 2 + query(1).byteLength + 100 * 16;
  assert.equal(received.byteLength, 2 * size);
  for (const [index, id] of [1, 2].entries()) {
    const answer = received.subarray(index * size + 2);
    assert.equal(answer[1], id);
    assert.equal(answer[2]! & 2, 0, "truncated");
    assert.equal(answer[7], 100);
  }
});
