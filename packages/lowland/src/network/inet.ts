// SPDX-License-Identifier: MIT

import type { MacAddress } from "../internal/ethernet.ts";
import type { Binding } from "./types.ts";

export const EthernetType = { IPv4: 0x0800, ARP: 0x0806 } as const;
export const IpProtocol = { ICMP: 1, TCP: 6, UDP: 17 } as const;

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

/** Parses `a.b.c.d/n`. */
export function parseCidr(cidr: string) {
  const [address, prefix, ...rest] = cidr.split("/");
  const prefixLength = Number(prefix);
  if (
    rest.length !== 0 ||
    address === undefined ||
    !Number.isInteger(prefixLength) ||
    prefixLength < 0 ||
    prefixLength > 32 ||
    String(prefixLength) !== prefix
  ) {
    throw new TypeError(`invalid IPv4 CIDR: ${cidr}`);
  }
  const ip = ipv4Number(address);
  const mask = prefixLength === 0 ? 0 : (0xffffffff << (32 - prefixLength)) >>> 0;
  return { ip, prefixLength, mask };
}

/** The Internet checksum (RFC 1071) over the concatenation of `parts`. */
export function checksum(...parts: readonly Uint8Array[]) {
  let sum = 0;
  let high: number | undefined;
  for (const part of parts) {
    for (const byte of part) {
      if (high === undefined) high = byte;
      else {
        sum += (high << 8) | byte;
        high = undefined;
      }
    }
  }
  if (high !== undefined) sum += high << 8;
  while (sum >>> 16) sum = (sum & 0xffff) + (sum >>> 16);
  return ~sum & 0xffff;
}

export function macEqual(a: readonly number[], b: readonly number[]) {
  for (let index = 0; index < 6; index++) if (a[index] !== b[index]) return false;
  return true;
}

export function validPort(port: number) {
  return Number.isInteger(port) && port > 0 && port <= 65535;
}

/** One received IPv4 packet, handed to a transport. */
export interface IpPacket {
  readonly source: number;
  readonly destination: number;
  readonly payload: Uint8Array;
  /** The Ethernet source of the frame that completed the packet. */
  readonly mac: MacAddress;
  /** The sending Ethernet port's lifetime. */
  readonly signal: AbortSignal;
  /** Addressed to this host's own IP address. */
  readonly local: boolean;
  /** Addressed to a broadcast IP or MAC. */
  readonly broadcast: boolean;
}

/** A peer's link address, resolved by ARP or learned from a received frame. */
export interface LinkPeer {
  readonly mac: MacAddress;
  /** The peer's Ethernet port lifetime. */
  readonly signal: AbortSignal;
}

/** What a transport needs from the IPv4 layer below it. */
export interface IpLayer {
  readonly address: number;
  send(
    mac: MacAddress,
    source: number,
    destination: number,
    protocol: number,
    payload: Uint8Array,
  ): Promise<void>;
  /** Whether `address` is the limited or this subnet's directed broadcast. */
  isBroadcast(address: number): boolean;
  /** Resolves an on-link address to its peer, by ARP. */
  resolve(address: number, signal?: AbortSignal): Promise<LinkPeer>;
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
  return { close, [Symbol.dispose]: close };
}
