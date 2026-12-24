// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { dnsServer, type DnsResolver } from "../../src/network/dns.ts";
import { ethernetNetwork } from "../../src/network/ethernet.ts";
import { ipv4Host } from "../../src/network/ipv4.ts";
import type { Binding, UdpDatagram } from "../../src/network/types.ts";

function fakeHost() {
  let handler: ((packet: UdpDatagram) => void | PromiseLike<void>) | undefined;
  let bound: number | undefined;
  const host = {
    bindUdp(port: number, receive: (packet: UdpDatagram) => void | PromiseLike<void>): Binding {
      bound = port;
      handler = receive;
      const close = () => {
        handler = undefined;
      };
      return { close, [Symbol.dispose]: close };
    },
    listenTcp: (): Binding => ({ close() {}, [Symbol.dispose]() {} }),
  };
  return {
    host,
    get bound() {
      return bound;
    },
    get open() {
      return handler !== undefined;
    },
    /** Sends a query and resolves with the answer, or undefined after a second of silence. */
    ask(data: Uint8Array) {
      assert.ok(handler, "nothing is bound");
      return new Promise<Uint8Array | undefined>((resolve) => {
        // Long enough that a busy machine does not pass for silence.
        const silence = setTimeout(() => resolve(undefined), 1000);
        void handler!({
          data,
          source: { hostname: "10.0.0.2", port: 40000 },
          target: { hostname: "10.0.0.1", port: 53 },
          macAddress: [2, 0, 0, 0, 0, 2],
          signal: new AbortController().signal,
          reply(data, destination) {
            assert.equal(destination, undefined, "answers go back to the sender");
            clearTimeout(silence);
            resolve(data);
            return Promise.resolve();
          },
        });
      });
    },
  };
}

function query(name: string, { id = 0xbeef, type = 1, klass = 1, flags = 0x0100 } = {}) {
  const labels = name
    .split(".")
    .flatMap((label) => [label.length, ...new TextEncoder().encode(label)]);
  const data = new Uint8Array(12 + labels.length + 5);
  const view = new DataView(data.buffer);
  view.setUint16(0, id);
  view.setUint16(2, flags);
  view.setUint16(4, 1);
  data.set(labels, 12);
  view.setUint16(12 + labels.length + 1, type);
  view.setUint16(12 + labels.length + 3, klass);
  return data;
}

function parse(data: Uint8Array | undefined) {
  assert.ok(data, "expected an answer");
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const flags = view.getUint16(2);
  let offset = 12;
  for (let i = 0; i < view.getUint16(4); i++) {
    while (data[offset] !== 0) offset += data[offset]! + 1;
    offset += 5;
  }
  const answers: string[] = [];
  for (let i = 0; i < view.getUint16(6); i++) {
    assert.equal(view.getUint16(offset), 0xc00c);
    assert.equal(view.getUint16(offset + 2), 1);
    assert.equal(view.getUint16(offset + 4), 1);
    assert.equal(view.getUint16(offset + 10), 4);
    answers.push([...data.subarray(offset + 12, offset + 16)].join("."));
    offset += 16;
  }
  assert.equal(offset, data.byteLength);
  return {
    id: view.getUint16(0),
    response: (flags & 0x8000) !== 0,
    rd: (flags & 0x0100) !== 0,
    truncated: (flags & 0x0200) !== 0,
    rcode: flags & 0xf,
    questions: view.getUint16(4),
    answers,
  };
}

function server(resolve?: DnsResolver) {
  const net = fakeHost();
  const dns = dnsServer(net.host, resolve);
  return { net, dns };
}

const a = (...addresses: string[]) => addresses.map((data) => ({ type: "A", data }) as const);

test("A queries are answered from a synchronous resolver", async () => {
  const questions: string[][] = [];
  const { net, dns } = server((name, type) => {
    questions.push([name, type]);
    return a("10.0.0.7", "203.0.113.9");
  });
  using _ = dns;
  assert.equal(net.bound, 53);
  const answer = parse(await net.ask(query("api.example.test", { id: 42 })));
  assert.deepEqual(answer, {
    id: 42,
    response: true,
    rd: true,
    truncated: false,
    rcode: 0,
    questions: 1,
    answers: ["10.0.0.7", "203.0.113.9"],
  });
  assert.deepEqual(questions, [["api.example.test", "A"]]);
});

test("an asynchronous resolver can answer for outside names", async () => {
  const { net, dns } = server(async (name) => {
    await new Promise((resolve) => setTimeout(resolve, 1));
    return name === "example.com" ? a("93.184.215.14") : [];
  });
  using _ = dns;
  assert.deepEqual(parse(await net.ask(query("example.com"))).answers, ["93.184.215.14"]);
  const empty = parse(await net.ask(query("missing.example")));
  assert.equal(empty.rcode, 0);
  assert.deepEqual(empty.answers, []);
});

test("without a resolver every query is refused", async () => {
  const { net, dns } = server();
  using _ = dns;
  const answer = parse(await net.ask(query("lowland", { id: 9 })));
  assert.equal(answer.id, 9);
  assert.equal(answer.rcode, 5);
  assert.equal(answer.questions, 1);
  assert.deepEqual(answer.answers, []);
});

test("a resolver may ignore the type, and unsupported types are not asked for", async () => {
  const types: string[] = [];
  const { net, dns } = server((_name, type) => {
    types.push(type);
    return a("10.0.0.1");
  });
  using _ = dns;
  for (const type of [28, 65, 255]) {
    const answer = parse(await net.ask(query("example.com", { type })));
    assert.equal(answer.rcode, 0);
    assert.deepEqual(answer.answers, []);
  }
  assert.deepEqual(types, ["AAAA"]);
});

test("a name can be missing, or exist without records", async () => {
  const { net, dns } = server((name) => (name === "missing" ? undefined : []));
  using _ = dns;
  const missing = parse(await net.ask(query("missing")));
  assert.equal(missing.rcode, 3);
  assert.equal(missing.questions, 1);
  assert.deepEqual(missing.answers, []);
  assert.equal(parse(await net.ask(query("empty"))).rcode, 0);
});

test("resolver failures and invalid records produce SERVFAIL", async () => {
  const { net, dns } = server((name, type) => {
    if (name === "throws") throw new Error("boom");
    if (name === "rejects") return Promise.reject(new Error("boom"));
    // The server knows nothing of any platform's error codes.
    if (name === "code") throw Object.assign(new Error("boom"), { code: "ENOTFOUND" });
    if (type === "A") return a("not an address");
    if (type === "AAAA") return [{ type, data: "::1]/" }];
    if (type === "TXT") return [{ type, data: ["x".repeat(256)] }];
    if (type === "MX") return [{ type, data: { priority: 70000, exchange: "a" } }];
    return [{ type: "CNAME", data: name === "label" ? "x".repeat(64) : "a..b" }];
  });
  using _ = dns;
  for (const name of ["throws", "rejects", "code", "bad"]) {
    assert.equal(parse(await net.ask(query(name))).rcode, 2, name);
  }
  for (const type of [5, 15, 16, 28]) {
    assert.equal(parse(await net.ask(query("bad", { type }))).rcode, 2, String(type));
  }
  assert.equal(parse(await net.ask(query("label", { type: 5 }))).rcode, 2);
});

test("long answers are truncated to a 512-byte response", async () => {
  const { net, dns } = server(() => a(...Array.from({ length: 100 }, (_, i) => `10.0.${i}.1`)));
  using _ = dns;
  const data = await net.ask(query("many"));
  assert.ok(data!.byteLength <= 512);
  assert.equal(parse(data).answers.length, 30);
  assert.equal(parse(data).truncated, true);
});

test("one TCP connection carries several queries, however they are split", async () => {
  using lan = ethernetNetwork();
  using router = ipv4Host(lan, "10.0.0.1/24");
  using client = ipv4Host(lan, "10.0.0.2/24");
  using _dns = dnsServer(router, () => a(...Array.from({ length: 100 }, (_, i) => `10.0.${i}.1`)));
  const connection = await client.connect(router.address, { port: 53 });
  const message = (id: number) => {
    const data = query("many", { id });
    return [data.byteLength >>> 8, data.byteLength & 0xff, ...data];
  };
  const bytes = Uint8Array.from([...message(1), ...message(2)]);
  const writer = connection.writable.getWriter();
  for (const [from, to] of [
    [0, 1],
    [1, 9],
    [9, bytes.length],
  ] as const) {
    await writer.write(bytes.slice(from, to));
  }
  await writer.close();
  // The server answers both, then closes.
  const received = new Uint8Array(await new Response(connection.readable).arrayBuffer());
  const length = new DataView(received.buffer).getUint16(0);
  assert.equal(received.byteLength, 2 * (2 + length));
  for (const [index, id] of [1, 2].entries()) {
    const start = index * (2 + length) + 2;
    const answer = parse(received.slice(start, start + length));
    assert.equal(answer.id, id);
    assert.equal(answer.truncated, false);
    assert.equal(answer.answers.length, 100);
  }
});

test("malformed queries get FORMERR or silence", async () => {
  const { net, dns } = server(() => a("10.0.0.1"));
  using _ = dns;
  const valid = query("a.b");
  assert.equal(await net.ask(new Uint8Array(5)), undefined, "too short for a header");
  assert.equal(await net.ask(query("a.b", { flags: 0x8000 })), undefined, "responses are ignored");

  const truncated = parse(await net.ask(valid.subarray(0, valid.byteLength - 2)));
  assert.equal(truncated.rcode, 1);
  assert.equal(truncated.questions, 0);

  const compressed = valid.slice();
  compressed[12] = 0xc0;
  assert.equal(parse(await net.ask(compressed)).rcode, 1);

  const two = valid.slice();
  new DataView(two.buffer).setUint16(4, 2);
  assert.equal(parse(await net.ask(two)).rcode, 1);

  assert.equal(
    parse(await net.ask(query("a.b", { flags: 0x2800 }))).rcode,
    4,
    "UPDATE is not implemented",
  );

  assert.deepEqual(parse(await net.ask(valid)).answers, ["10.0.0.1"]);
});

test("close stops answering", async () => {
  let release!: () => void;
  const { net, dns } = server(
    () => new Promise((resolve) => (release = () => resolve(a("10.0.0.1")))),
  );
  const pending = net.ask(query("slow"));
  await new Promise((resolve) => setTimeout(resolve, 1));
  dns.close();
  assert.equal(net.open, false);
  release();
  assert.equal(await pending, undefined);
});
