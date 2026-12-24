// SPDX-License-Identifier: MIT

import type { Type } from "../bytes/index.ts";
import type { MacAddress } from "../internal/ethernet.ts";
import type { Binding } from "./types.ts";
import { dispose } from "../internal/disposal.ts";

export const EthernetType = { IPv4: 0x0800, ARP: 0x0806, IPv6: 0x86dd } as const;
export const IpProtocol = { ICMP: 1, TCP: 6, UDP: 17, ICMPV6: 58 } as const;

export const BROADCAST_MAC: MacAddress = [0xff, 0xff, 0xff, 0xff, 0xff, 0xff];
export const BROADCAST_IP = 0xffffffff;

/** Parses a dotted-quad IPv4 address into an unsigned 32-bit number. */
export function ipv4Number(address: string) {
  const parts = address.split(".");
  if (parts.length !== 4) throw new TypeError(`invalid IPv4 address: ${address}`);
  let result = 0;
  for (const part of parts) {
    const byte = Number(part);
    if (!Number.isInteger(byte) || byte < 0 || byte > 255 || String(byte) !== part) {
      throw new TypeError(`invalid IPv4 address: ${address}`);
    }
    result = (result << 8) | byte;
  }
  return result >>> 0;
}

export function ipv4String(address: number) {
  return [address >>> 24, (address >>> 16) & 255, (address >>> 8) & 255, address & 255].join(".");
}

/** The sixteen bytes of an IPv6 address, in network order. */
export function ipv6Bytes(address: string): number[] {
  if (!/^[0-9a-f:.]+$/i.test(address)) throw new TypeError(`invalid IPv6 address: ${address}`);
  // URL parsing validates the address and writes it as plain hex groups.
  const [head, tail] = new URL(`http://[${address}]`).hostname.slice(1, -1).split("::");
  const groups = (part = "") => (part === "" ? [] : part.split(":").map((g) => parseInt(g, 16)));
  const [before, after] = [groups(head), groups(tail)];
  const zeros = new Array<number>(8 - before.length - after.length).fill(0);
  return [...before, ...zeros, ...after].flatMap((group) => [group >>> 8, group & 0xff]);
}

/** Parses an IPv6 address into an unsigned 128-bit number. */
export function ipv6Number(address: string) {
  return ipv6Bytes(address).reduce((value, byte) => (value << 8n) | BigInt(byte), 0n);
}

/** Writes an IPv6 address as RFC 5952 asks, like Linux and browsers do. */
export function ipv6String(address: bigint) {
  const groups = address.toString(16).padStart(32, "0").match(/.{4}/g)!;
  return new URL(`http://[${groups.join(":")}]`).hostname.slice(1, -1);
}

/** An IPv6 address inside a packet. */
export const Ipv6Address: Type<bigint> = {
  size: 16,
  get: (view, offset) => (view.getBigUint64(offset) << 64n) | view.getBigUint64(offset + 8),
  set(view, offset, value) {
    view.setBigUint64(offset, value >> 64n);
    view.setBigUint64(offset + 8, value & 0xffff_ffff_ffff_ffffn);
  },
};

/** Splits `address/n`, where `n` is at most `bits`. */
export function splitCidr(cidr: string, name: "IPv4" | "IPv6", bits: number) {
  const [address, prefix, ...rest] = cidr.split("/");
  const prefixLength = Number(prefix);
  if (
    rest.length !== 0 ||
    address === undefined ||
    !Number.isInteger(prefixLength) ||
    prefixLength < 0 ||
    prefixLength > bits ||
    String(prefixLength) !== prefix
  ) {
    throw new TypeError(`invalid ${name} CIDR: ${cidr}`);
  }
  return { address, prefixLength };
}

/** Parses `a.b.c.d/n`. */
export function parseCidr(cidr: string) {
  const { address, prefixLength } = splitCidr(cidr, "IPv4", 32);
  const ip = ipv4Number(address);
  const mask = prefixLength === 0 ? 0 : (0xffffffff << (32 - prefixLength)) >>> 0;
  return { ip, prefixLength, mask };
}

export function macEqual(a: ArrayLike<number>, b: ArrayLike<number>) {
  for (let index = 0; index < 6; index++) if (a[index] !== b[index]) return false;
  return true;
}

export function validPort(port: number) {
  return Number.isInteger(port) && port > 0 && port <= 65535;
}

/** An IPv4 address as a number, or an IPv6 address as a bigint. */
export type IpAddress = number | bigint;

/** One received IP packet, handed to a transport. */
export interface IpPacket<A extends IpAddress> {
  readonly source: A;
  readonly destination: A;
  readonly payload: Uint8Array;
  /** The Ethernet source of the frame that completed the packet. */
  readonly mac: MacAddress;
  /** The sending Ethernet port's lifetime. */
  readonly signal: AbortSignal;
  /** Addressed to one of this host's own IP addresses. */
  readonly local: boolean;
  /** Addressed to a broadcast or multicast IP or MAC. */
  readonly broadcast: boolean;
}

/** A peer's link address, resolved by ARP or NDP, or learned from a received frame. */
export interface LinkPeer {
  readonly mac: MacAddress;
  /** The peer's Ethernet port lifetime. */
  readonly signal: AbortSignal;
}

/** What a transport needs from the IP layer below it. */
export interface IpLayer<A extends IpAddress> {
  readonly name: "IPv4" | "IPv6";
  readonly address: A;
  /** The largest TCP segment that fits one frame, advertised to peers. */
  readonly mss: number;
  /** The segment size of a peer that advertises none. */
  readonly defaultMss: number;
  /** Whether `send` takes a `segment_size`, and large payloads with it. */
  canOffload(peer: LinkPeer): boolean;
  parse(hostname: string): A;
  format(address: A): string;
  /** What a transport's checksum covers besides its own packet. */
  pseudoHeader(source: A, destination: A, protocol: number, length: number): Uint8Array;
  send(
    mac: MacAddress,
    source: A,
    destination: A,
    protocol: number,
    payload: Uint8Array,
    segment_size?: number,
  ): Promise<void>;
  /** Whether `address` is the limited or this subnet's directed broadcast. */
  isBroadcast(address: A): boolean;
  /** Resolves an on-link address to its peer, by ARP or NDP. */
  resolve(address: A, signal?: AbortSignal): Promise<LinkPeer>;
}

/** Allocates ephemeral ports round-robin from the IANA dynamic range. */
export class PortAllocator {
  private next = 49152 + Math.floor(Math.random() * (65536 - 49152));

  allocate(inUse: (port: number) => boolean) {
    for (let attempts = 0; attempts < 65536 - 49152; attempts++) {
      const port = this.next;
      this.next = port === 65535 ? 49152 : port + 1;
      if (!inUse(port)) return port;
    }
    throw new Error("no network ports available");
  }
}

/** Runs `abort` when `signal` aborts, until the returned function is called. */
export function onAbort(signal: AbortSignal, abort: () => void) {
  if (signal.aborted) {
    abort();
    return () => {};
  }
  signal.addEventListener("abort", abort, { once: true });
  return () => signal.removeEventListener("abort", abort);
}

/** Disposing a binding twice must not remove a later binding of the same handler. */
export function binding(unbind: () => void): Binding {
  let active = true;
  function close() {
    if (!active) return;
    active = false;
    unbind();
  }
  return { close, [dispose]: close };
}
