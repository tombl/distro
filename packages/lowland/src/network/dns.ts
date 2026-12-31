// SPDX-License-Identifier: MIT

import { Bytes, FixedArray, Reader, Struct, type Type, U16BE, U32BE, U8 } from "../bytes/index.ts";
import { ipv4_number } from "./ip.ts";
import type { TcpHandler } from "./tcp.ts";
import type { UdpHandler } from "./udp.ts";

const DNS_PORT = 53;
const DEFAULT_TTL = 60;
/** The longest answer every client accepts over UDP. Longer ones need TCP. */
const MAX_UDP_SIZE = 512;
const MAX_TCP_SIZE = 0xffff;

/** A `U16BE` that throws for a number that doesn't fit, instead of cutting it off. */
const CheckedU16: Type<number> = {
  ...U16BE,
  set(dv, offset, value) {
    if (value !== (value & 0xffff)) throw new RangeError(`not a 16-bit number: ${value}`);
    U16BE.set(dv, offset, value);
  },
};

class DnsHeader extends Struct({
  id: U16BE,
  flags: U16BE,
  question_count: U16BE,
  answer_count: U16BE,
  authority_count: U16BE,
  additional_count: U16BE,
}) {}

class DnsQuestionFooter extends Struct({ type: U16BE, klass: U16BE }) {}

class DnsRecordHeader extends Struct({
  name: U16BE,
  type: U16BE,
  klass: U16BE,
  ttl: U32BE,
  length: CheckedU16,
}) {}

class DnsSrvHeader extends Struct({ priority: CheckedU16, weight: CheckedU16, port: CheckedU16 }) {}

const Rcode = { NOERROR: 0, FORMERR: 1, SERVFAIL: 2, NXDOMAIN: 3, NOTIMP: 4 } as const;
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

/** Reads the single uncompressed question of a standard query. Throws if it is malformed. */
function parse_question(query: Uint8Array) {
  const reader = new Reader(query);
  if (reader.struct(DnsHeader).question_count !== 1) throw new RangeError("not one question");
  const labels: string[] = [];
  for (;;) {
    const length = reader.struct(U8);
    if (length === 0) break;
    if (length > 63) throw new RangeError("compressed DNS name");
    labels.push(new TextDecoder().decode(reader.bytes(length)));
  }
  if (reader.offset - DnsHeader.size > 255) throw new RangeError("DNS name is too long");
  const { type, klass } = reader.struct(DnsQuestionFooter);
  // The answer repeats the whole section.
  const section = query.subarray(DnsHeader.size, reader.offset);
  return { section, hostname: labels.join("."), type, klass };
}

/** Appends a length-prefixed string, as in names and TXT records. */
function append_string(data: Bytes, value: string, limit: number) {
  const bytes = new TextEncoder().encode(value);
  if (bytes.byteLength > limit) throw new RangeError(`longer than ${limit} bytes: ${value}`);
  data.alloc(U8).value = bytes.byteLength;
  data.append(bytes);
}

function append_name(data: Bytes, name: string) {
  const start = data.length;
  const labels = name.replace(/\.$/, "");
  for (const label of labels === "" ? [] : labels.split(".")) {
    if (label === "") throw new TypeError(`invalid DNS name: ${name}`);
    append_string(data, label, 63);
  }
  data.alloc(U8).value = 0;
  if (data.length - start > 255) throw new RangeError(`DNS name is too long: ${name}`);
}

function parse_ipv6(address: string) {
  if (!/^[0-9a-f:.]+$/i.test(address)) throw new TypeError(`invalid IPv6 address: ${address}`);
  // URL parsing validates the address and writes it as plain hex groups.
  const [head, tail] = new URL(`http://[${address}]`).hostname.slice(1, -1).split("::");
  const groups = (part = "") => (part === "" ? [] : part.split(":").map((g) => parseInt(g, 16)));
  const [before, after] = [groups(head), groups(tail)];
  const zeros = Array.from({ length: 8 - before.length - after.length }, () => 0);
  return [...before, ...zeros, ...after];
}

function encode_record(record: DnsRecord) {
  const result = new Bytes();
  const header = result.alloc(DnsRecordHeader);
  switch (record.type) {
    case "A":
      result.alloc(U32BE).value = ipv4_number(record.data);
      break;
    case "AAAA":
      result.alloc(FixedArray(U16BE, 8)).value = parse_ipv6(record.data);
      break;
    case "CNAME":
    case "NS":
    case "PTR":
      append_name(result, record.data);
      break;
    case "MX":
      result.alloc(CheckedU16).value = record.data.priority;
      append_name(result, record.data.exchange);
      break;
    case "SRV": {
      const { priority, weight, port, name } = record.data;
      result.alloc(DnsSrvHeader).value = { priority, weight, port };
      append_name(result, name);
      break;
    }
    case "TXT":
      for (const value of record.data) append_string(result, value, 255);
  }
  header.value = {
    name: 0xc000 | DnsHeader.size, // the name of the question, which follows the header
    type: RecordType[record.type],
    klass: 1, // IN
    ttl: record.ttl ?? DEFAULT_TTL,
    length: result.length - DnsRecordHeader.size,
  };
  return result.array;
}

function response(
  { id, flags }: DnsHeader,
  rcode: number,
  question?: Uint8Array,
  records: readonly Uint8Array[] = [],
  limit = MAX_UDP_SIZE,
) {
  const result = new Bytes(MAX_UDP_SIZE);
  const header = result.alloc(DnsHeader);
  if (question) result.append(question);
  let count = 0;
  for (const record of records) {
    if (result.length + record.byteLength > limit) break;
    result.append(record);
    count++;
  }
  const truncated = count < records.length ? TRUNCATED : 0;
  header.value = {
    id,
    // A response, echoing the query's opcode and recursion desired bits.
    flags: 0x8080 | (flags & 0x7900) | truncated | rcode,
    question_count: question ? 1 : 0,
    answer_count: count,
    authority_count: 0,
    additional_count: 0,
  };
  return result.array;
}

async function answer(query: Uint8Array, resolve: DnsResolver, limit: number) {
  if (query.byteLength < DnsHeader.size) return;
  const header = new DnsHeader(query);
  // Never answer a response, which could loop between two servers.
  if (header.flags & 0x8000) return;
  if ((header.flags >> 11) & 0xf) return response(header, Rcode.NOTIMP);
  let question;
  try {
    question = parse_question(query);
  } catch {
    return response(header, Rcode.FORMERR);
  }
  const { section, hostname } = question;
  const type = question.klass === 1 ? record_types.get(question.type) : undefined;
  // A type that DnsRecord cannot carry has no data here, but the name may still exist.
  if (!type) return response(header, Rcode.NOERROR, section);
  try {
    const records = await resolve(hostname, type);
    if (!records) return response(header, Rcode.NXDOMAIN, section);
    const encoded = records.filter((record) => record.type === type).map(encode_record);
    return response(header, Rcode.NOERROR, section, encoded, limit);
  } catch {
    return response(header, Rcode.SERVFAIL, section);
  }
}

/** What DNS needs from the host that it runs on. */
interface DnsHost {
  bind_udp(port: number, handler: UdpHandler): void;
  listen_tcp(port: number, handler: TcpHandler): void;
}

/** Answers DNS queries to `host` from `resolve`, over UDP and TCP. */
export function dns_server(host: DnsHost, resolve: DnsResolver) {
  host.bind_udp(DNS_PORT, async (query, reply) => {
    const data = await answer(query, resolve, MAX_UDP_SIZE);
    // The guest asks again if the answer is lost.
    if (data) await reply(data).catch(() => {});
  });

  // Over TCP, each message follows its length.
  host.listen_tcp(DNS_PORT, async (session) => {
    const reader = session.readable.getReader();
    const writer = session.writable.getWriter();
    let buffer = new Uint8Array();
    for (;;) {
      const end = 2 + (buffer.byteLength < 2 ? 0 : new Reader(buffer).struct(U16BE));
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
      if (!data) break;
      buffer = buffer.slice(end);
      const message = new Bytes(2 + data.byteLength);
      message.alloc(U16BE).value = data.byteLength;
      message.append(data);
      await writer.write(message.array);
    }
    await writer.close();
  });
}
