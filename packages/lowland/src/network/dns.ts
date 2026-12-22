// SPDX-License-Identifier: MIT

import { ipv4Number } from "./inet.ts";
import type { IPv4Host, UdpDatagram } from "./types.ts";

const DNS_PORT = 53;
const HEADER_SIZE = 12;
const TTL = 60;

const Rcode = { NOERROR: 0, FORMERR: 1, SERVFAIL: 2, NOTIMP: 4, REFUSED: 5 } as const;

export interface DnsServerOptions {
  /**
   * Returns the IPv4 addresses for a name, which may be empty. Without a
   * resolver, every query is refused.
   */
  readonly resolve4?: (hostname: string) => readonly string[] | PromiseLike<readonly string[]>;
}

/** A DNS service on a host's UDP port 53, created by `dnsServer`. */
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

function response(
  id: number,
  flags: number,
  rcode: number,
  question?: Question,
  addresses: readonly number[] = [],
) {
  const section = question?.section ?? new Uint8Array();
  const data = new Uint8Array(HEADER_SIZE + section.byteLength + addresses.length * 16);
  const view = new DataView(data.buffer);
  view.setUint16(0, id);
  // A response, echoing the query's opcode and recursion desired bits.
  view.setUint16(2, 0x8000 | (flags & 0x7900) | (rcode === Rcode.REFUSED ? 0 : 0x80) | rcode);
  view.setUint16(4, question ? 1 : 0);
  view.setUint16(6, addresses.length);
  data.set(section, HEADER_SIZE);
  let offset = HEADER_SIZE + section.byteLength;
  for (const address of addresses) {
    view.setUint16(offset, 0xc00c); // the name of the question
    view.setUint16(offset + 2, 1); // A
    view.setUint16(offset + 4, 1); // IN
    view.setUint32(offset + 6, TTL);
    view.setUint16(offset + 10, 4);
    view.setUint32(offset + 12, address);
    offset += 16;
  }
  return data;
}

async function answer(query: Uint8Array, resolve4: DnsServerOptions["resolve4"]) {
  if (query.byteLength < HEADER_SIZE) return;
  const view = new DataView(query.buffer, query.byteOffset, query.byteLength);
  const id = view.getUint16(0);
  const flags = view.getUint16(2);
  // Never answer a response, which could loop between two servers.
  if (flags & 0x8000) return;
  if ((flags >> 11) & 0xf) return response(id, flags, Rcode.NOTIMP);
  const question = view.getUint16(4) === 1 ? parse_question(query) : undefined;
  if (!question) return response(id, flags, Rcode.FORMERR);
  if (!resolve4) return response(id, flags, Rcode.REFUSED, question);
  // Other record types have no data here, but the name may still exist.
  if (question.type !== 1 || question.klass !== 1)
    return response(id, flags, Rcode.NOERROR, question);
  let addresses: number[];
  try {
    addresses = (await resolve4(question.hostname)).map(ipv4Number);
  } catch {
    return response(id, flags, Rcode.SERVFAIL, question);
  }
  // Keep the answer within a plain 512-byte UDP response.
  const room = Math.floor((512 - HEADER_SIZE - question.section.byteLength) / 16);
  return response(id, flags, Rcode.NOERROR, question, addresses.slice(0, Math.max(room, 0)));
}

/**
 * Runs a DNS server on `host` that answers A queries from `resolve4`. A
 * resolver that throws produces SERVFAIL; other record types get an empty
 * answer.
 */
export function dnsServer(
  host: Pick<IPv4Host, "bindUdp">,
  options: DnsServerOptions = {},
): DnsServer {
  const { resolve4 } = options;
  let closed = false;
  async function receive(packet: UdpDatagram) {
    const data = await answer(packet.data, resolve4);
    if (!data || closed) return;
    await packet.reply(data).catch(() => {
      // The client retries a lost answer.
    });
  }
  const binding = host.bindUdp(DNS_PORT, (packet) => {
    void receive(packet);
  });
  function close() {
    closed = true;
    binding.close();
  }
  return { close, [Symbol.dispose]: close };
}
