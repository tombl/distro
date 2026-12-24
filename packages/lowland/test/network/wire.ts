// SPDX-License-Identifier: MIT

// Raw frames for driving an IP host from a port that is not one.

import type { EthernetNetwork, MacAddress } from "../../src/internal/ethernet.ts";
import { checksum } from "../../src/internal/checksum.ts";
import { ipv4Number, ipv4String, ipv6Bytes } from "../../src/network/inet.ts";

export const BROADCAST: MacAddress = [0xff, 0xff, 0xff, 0xff, 0xff, 0xff];
export const SYN = 0x02;
export const RST = 0x04;
export const ACK = 0x10;
export const FIN = 0x01;

export function u16(value: number) {
  return [value >>> 8, value & 0xff];
}

function u32(value: number) {
  return [value >>> 24, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
}

export function ethernet(
  destination: MacAddress,
  source: MacAddress,
  type: number,
  payload: Uint8Array,
) {
  return Uint8Array.from([...destination, ...source, ...u16(type), ...payload]);
}

export function ipv4(
  source: string,
  destination: string,
  protocol: number,
  payload: Uint8Array,
  flags_and_fragment_offset = 0x4000,
) {
  const header = Uint8Array.from([
    0x45,
    0,
    ...u16(20 + payload.byteLength),
    0,
    0,
    ...u16(flags_and_fragment_offset),
    64,
    protocol,
    0,
    0,
    ...u32(ipv4Number(source)),
    ...u32(ipv4Number(destination)),
  ]);
  header.set(u16(checksum(header)), 10);
  return Uint8Array.from([...header, ...payload]);
}

export function ipv6(
  source: string,
  destination: string,
  next: number,
  payload: Uint8Array,
  hops = 255,
) {
  return Uint8Array.from([
    ...[0x60, 0, 0, 0],
    ...u16(payload.byteLength),
    ...[next, hops],
    ...ipv6Bytes(source),
    ...ipv6Bytes(destination),
    ...payload,
  ]);
}

export function ipv6_pseudo(source: string, destination: string, next: number, length: number) {
  const addresses = [...ipv6Bytes(source), ...ipv6Bytes(destination)];
  return Uint8Array.from([...addresses, 0, 0, ...u16(length), 0, 0, 0, next]);
}

/** The checksum of a transport's message, as it goes in the header. */
export function ipv6_checksum(
  source: string,
  destination: string,
  next: number,
  message: Uint8Array,
) {
  return u16(checksum(ipv6_pseudo(source, destination, next, message.byteLength), message));
}

export function udp(source_port: number, destination_port: number, payload: Uint8Array) {
  return Uint8Array.from([
    ...u16(source_port),
    ...u16(destination_port),
    ...u16(8 + payload.byteLength),
    0,
    0,
    ...payload,
  ]);
}

export function icmp(type: number, code: number, rest: Uint8Array) {
  const message = Uint8Array.from([type, code, 0, 0, ...rest]);
  message.set(u16(checksum(message)), 2);
  return message;
}

export function tcp(
  source_port: number,
  destination_port: number,
  sequence: number,
  acknowledgement: number,
  flags: number,
  payload = new Uint8Array(),
) {
  // Checksums go unchecked on receipt, so leave them zero.
  return Uint8Array.from([
    ...u16(source_port),
    ...u16(destination_port),
    ...u32(sequence),
    ...u32(acknowledgement),
    5 << 4,
    flags,
    ...u16(0xffff),
    0,
    0,
    0,
    0,
    ...payload,
  ]);
}

export interface ParsedFrame {
  destination: MacAddress;
  source: MacAddress;
  type: number;
  ip?: { source: string; destination: string; protocol: number; payload: Uint8Array };
  tcp?: {
    source_port: number;
    destination_port: number;
    sequence: number;
    acknowledgement: number;
    flags: number;
    payload: Uint8Array;
  };
  udp?: { source_port: number; destination_port: number; payload: Uint8Array };
}

export function parse(frame: Uint8Array): ParsedFrame {
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  const result: ParsedFrame = {
    destination: [...frame.subarray(0, 6)] as unknown as MacAddress,
    source: [...frame.subarray(6, 12)] as unknown as MacAddress,
    type: view.getUint16(12),
  };
  if (result.type !== 0x0800) return result;
  const header_length = (frame[14]! & 0x0f) * 4;
  const total = view.getUint16(16);
  const payload = frame.subarray(14 + header_length, 14 + total);
  result.ip = {
    source: ipv4String(view.getUint32(26)),
    destination: ipv4String(view.getUint32(30)),
    protocol: frame[23]!,
    payload,
  };
  const p = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  if (result.ip.protocol === 6) {
    result.tcp = {
      source_port: p.getUint16(0),
      destination_port: p.getUint16(2),
      sequence: p.getUint32(4),
      acknowledgement: p.getUint32(8),
      flags: payload[13]!,
      payload: payload.subarray((payload[12]! >>> 4) * 4),
    };
  } else if (result.ip.protocol === 17) {
    result.udp = {
      source_port: p.getUint16(0),
      destination_port: p.getUint16(2),
      payload: payload.subarray(8, p.getUint16(4)),
    };
  }
  return result;
}

/** A bare switch port that records what reaches it. */
export function rawPort(lan: EthernetNetwork) {
  const frames: ParsedFrame[] = [];
  let waiting: (() => void) | undefined;
  const port = lan.addPort((frame) => {
    frames.push(parse(frame));
    waiting?.();
  });
  return {
    port,
    frames,
    send: (frame: Uint8Array) => port.send(frame),
    /** Resolves with the first recorded frame matching `predicate`, removing it. */
    async next(predicate: (frame: ParsedFrame) => boolean = () => true) {
      for (;;) {
        const index = frames.findIndex(predicate);
        if (index !== -1) return frames.splice(index, 1)[0]!;
        await new Promise<void>((resolve) => (waiting = resolve));
      }
    },
  };
}

/** Lets microtasks and immediate callbacks run. */
export function settle() {
  return new Promise((resolve) => setImmediate(resolve));
}
