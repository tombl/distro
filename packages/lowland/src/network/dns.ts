// SPDX-License-Identifier: MIT

/// <reference lib="esnext.disposable" preserve="true" />

import { ipv4Number } from "./inet.ts";
import type { Binding, IPv4Host, TcpSession, UdpDatagram } from "./types.ts";
import { dispose } from "../internal/disposal.ts";

const DNS_PORT = 53;
const HEADER_SIZE = 12;
const DEFAULT_TTL = 60;
/** The longest answer every client accepts over UDP. Longer ones need TCP. */
const MAX_UDP_SIZE = 512;
const MAX_TCP_SIZE = 0xffff;

const Rcode = {
  NOERROR: 0,
  FORMERR: 1,
  SERVFAIL: 2,
  NXDOMAIN: 3,
  NOTIMP: 4,
  REFUSED: 5,
} as const;
const TRUNCATED = 0x0200;

const RecordType = { A: 1, NS: 2, CNAME: 5, PTR: 12, MX: 15, TXT: 16, AAAA: 28, SRV: 33 } as const;
const record_types = new Map(
  Object.entries(RecordType).map(([name, code]) => [code as number, name as DnsRecordType]),
);

/** One DNS record, without the name it belongs to. */
export type DnsRecord = {
  /** Seconds a client may cache the record. Defaults to 60. */
  readonly ttl?: number;
} & (
  | {
      /** `data` is an address for `A` and `AAAA`, and a name for the others. */
      readonly type: "A" | "AAAA" | "CNAME" | "NS" | "PTR";
      readonly data: string;
    }
  | {
      readonly type: "MX";
      readonly data: { readonly priority: number; readonly exchange: string };
    }
  | {
      readonly type: "SRV";
      readonly data: {
        readonly priority: number;
        readonly weight: number;
        readonly port: number;
        readonly name: string;
      };
    }
  | {
      /** The record's strings, each at most 255 bytes. */
      readonly type: "TXT";
      readonly data: readonly string[];
    }
);

export type DnsRecordType = DnsRecord["type"];

/**
 * Looks up `name`. Return its records, an empty list if the name exists
 * without any, or `undefined` if it does not exist. Throw if the lookup
 * failed and the client should try again.
 *
 * Only records of the requested `type` are sent, so a resolver may ignore
 * `type` and return everything it knows. For a name that is an alias, return
 * the records the alias leads to.
 */
export type DnsResolver = (
  name: string,
  type: DnsRecordType,
) => readonly DnsRecord[] | undefined | PromiseLike<readonly DnsRecord[] | undefined>;

/** A DNS service on a host's port 53, created by `dnsServer`. */
export interface DnsServer extends Disposable {
  close(): void;
}

interface Question {
  readonly id: number;
  /** The question section, copied into the answer. */
  readonly section: Uint8Array;
  readonly hostname: string;
  readonly type: number;
  readonly klass: number;
}

/** Reads the single uncompressed question of a standard query. */
function parse_question(query: Uint8Array) {
  const labels: string[] = [];
  let offset = HEADER_SIZE;
  for (;;) {
    const length = query[offset++];
    if (length === undefined || (length & 0xc0) !== 0 || offset + length > query.byteLength) return;
    if (length === 0) break;
    labels.push(new TextDecoder().decode(query.subarray(offset, offset + length)));
    offset += length;
  }
  if (offset - HEADER_SIZE > 255 || offset + 4 > query.byteLength) return;
  const view = new DataView(query.buffer, query.byteOffset, query.byteLength);
  return {
    id: view.getUint16(0),
    section: query.subarray(HEADER_SIZE, offset + 4),
    hostname: labels.join("."),
    type: view.getUint16(offset),
    klass: view.getUint16(offset + 2),
  } satisfies Question;
}

function u16(value: number) {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff) {
    throw new RangeError(`not a 16-bit number: ${value}`);
  }
  return [value >>> 8, value & 0xff];
}

function u32(value: number) {
  return [value >>> 24, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
}

/** A length-prefixed string, as in names and TXT records. */
function short_string(value: string, limit: number) {
  const bytes = new TextEncoder().encode(value);
  if (bytes.byteLength > limit) throw new RangeError(`longer than ${limit} bytes: ${value}`);
  return [bytes.byteLength, ...bytes];
}

function encode_name(name: string) {
  const labels = name.replace(/\.$/, "");
  if (labels === "") return [0];
  const bytes = labels.split(".").flatMap((label) => {
    if (label === "") throw new TypeError(`invalid DNS name: ${name}`);
    return short_string(label, 63);
  });
  if (bytes.length > 254) throw new RangeError(`DNS name is too long: ${name}`);
  return [...bytes, 0];
}

function encode_ipv6(address: string) {
  if (!/^[0-9a-f:.]+$/i.test(address)) throw new TypeError(`invalid IPv6 address: ${address}`);
  // URL parsing validates the address and writes it as plain hex groups.
  const [head, tail] = new URL(`http://[${address}]`).hostname.slice(1, -1).split("::");
  const groups = (part = "") => (part === "" ? [] : part.split(":").map((g) => parseInt(g, 16)));
  const [before, after] = [groups(head), groups(tail)];
  const zeros = new Array<number>(8 - before.length - after.length).fill(0);
  return [...before, ...zeros, ...after].flatMap(u16);
}

function encode_data(record: DnsRecord) {
  switch (record.type) {
    case "A":
      return u32(ipv4Number(record.data));
    case "AAAA":
      return encode_ipv6(record.data);
    case "CNAME":
    case "NS":
    case "PTR":
      return encode_name(record.data);
    case "MX":
      return [...u16(record.data.priority), ...encode_name(record.data.exchange)];
    case "SRV": {
      const { priority, weight, port, name } = record.data;
      return [...u16(priority), ...u16(weight), ...u16(port), ...encode_name(name)];
    }
    case "TXT":
      return record.data.flatMap((value) => short_string(value, 255));
  }
}

function encode_record(record: DnsRecord) {
  const data = encode_data(record);
  return [
    ...[0xc0, HEADER_SIZE], // the name of the question
    ...u16(RecordType[record.type]),
    ...u16(1), // IN
    ...u32(record.ttl ?? DEFAULT_TTL),
    ...u16(data.length),
    ...data,
  ];
}

function response(
  id: number,
  flags: number,
  rcode: number,
  question?: Question,
  records: readonly number[][] = [],
  limit = MAX_UDP_SIZE,
) {
  const section = question?.section ?? new Uint8Array();
  let size = HEADER_SIZE + section.byteLength;
  let count = 0;
  for (const record of records) {
    if (size + record.length > limit) break;
    size += record.length;
    count++;
  }
  const data = new Uint8Array(size);
  const view = new DataView(data.buffer);
  view.setUint16(0, id);
  // A response, echoing the query's opcode and recursion desired bits.
  view.setUint16(
    2,
    0x8000 |
      (flags & 0x7900) |
      (count < records.length ? TRUNCATED : 0) |
      (rcode === Rcode.REFUSED ? 0 : 0x80) |
      rcode,
  );
  view.setUint16(4, question ? 1 : 0);
  view.setUint16(6, count);
  data.set(section, HEADER_SIZE);
  let offset = HEADER_SIZE + section.byteLength;
  for (const record of records.slice(0, count)) {
    data.set(record, offset);
    offset += record.length;
  }
  return data;
}

async function answer(query: Uint8Array, resolve: DnsResolver | undefined, limit: number) {
  if (query.byteLength < HEADER_SIZE) return;
  const view = new DataView(query.buffer, query.byteOffset, query.byteLength);
  const id = view.getUint16(0);
  const flags = view.getUint16(2);
  // Never answer a response, which could loop between two servers.
  if (flags & 0x8000) return;
  if ((flags >> 11) & 0xf) return response(id, flags, Rcode.NOTIMP);
  const question = view.getUint16(4) === 1 ? parse_question(query) : undefined;
  if (!question) return response(id, flags, Rcode.FORMERR);
  if (!resolve) return response(id, flags, Rcode.REFUSED, question);
  const type = question.klass === 1 ? record_types.get(question.type) : undefined;
  // A type that DnsRecord cannot carry has no data here, but the name may still exist.
  if (!type) return response(id, flags, Rcode.NOERROR, question);
  try {
    const records = await resolve(question.hostname, type);
    if (!records) return response(id, flags, Rcode.NXDOMAIN, question);
    const encoded = records.filter((record) => record.type === type).map(encode_record);
    return response(id, flags, Rcode.NOERROR, question, encoded, limit);
  } catch {
    return response(id, flags, Rcode.SERVFAIL, question);
  }
}

/**
 * Runs a DNS server on `host`, answering from `resolve`. Without a resolver,
 * every query is refused.
 *
 * @example Give every name the same address
 * ```ts
 * dnsServer(host, () => [{ type: "A", data: host.address }]);
 * ```
 */
export function dnsServer(
  host: Pick<IPv4Host, "bindUdp" | "listenTcp">,
  resolve?: DnsResolver,
): DnsServer {
  let closed = false;

  async function receive(packet: UdpDatagram) {
    const data = await answer(packet.data, resolve, MAX_UDP_SIZE);
    if (!data || closed) return;
    await packet.reply(data).catch(() => {
      // The client retries a lost answer.
    });
  }

  /** Over TCP, each message follows its length. */
  async function serve(session: TcpSession) {
    const reader = session.readable.getReader();
    const writer = session.writable.getWriter();
    let buffer = new Uint8Array();
    while (!closed) {
      const end = 2 + (buffer.byteLength < 2 ? 0 : (buffer[0]! << 8) | buffer[1]!);
      if (buffer.byteLength < end) {
        const { value, done } = await reader.read();
        if (done) break;
        const joined = new Uint8Array(buffer.byteLength + value.byteLength);
        joined.set(buffer);
        joined.set(value, buffer.byteLength);
        buffer = joined;
        continue;
      }
      const data = await answer(buffer.subarray(2, end), resolve, MAX_TCP_SIZE);
      if (!data || closed) break;
      buffer = buffer.slice(end);
      const message = new Uint8Array(2 + data.byteLength);
      message.set(u16(data.byteLength));
      message.set(data, 2);
      await writer.write(message);
    }
    await writer.close();
  }

  const tcp = host.listenTcp(DNS_PORT, serve);
  let udp: Binding;
  try {
    udp = host.bindUdp(DNS_PORT, (packet) => {
      void receive(packet);
    });
  } catch (error) {
    tcp.close();
    throw error;
  }

  function close() {
    closed = true;
    udp.close();
    tcp.close();
  }
  return { close, [dispose]: close };
}
