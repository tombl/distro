import type { EthernetDevice, MacAddress } from "../devices/net.ts";

export const GATEWAY_ADDRESS = "192.0.2.1";
export const GATEWAY_IP = ipv4_number(GATEWAY_ADDRESS);

export const IpProtocol = { ICMP: 1, TCP: 6, UDP: 17 } as const;

/** One end of a connection: transport, host, and port. */
export interface NetworkAddress {
  readonly transport: "tcp" | "udp";
  readonly hostname: string;
  readonly port: number;
}

export interface Attachment {
  readonly address: string;
  readonly ip: number;
  readonly mac_address: MacAddress;
  readonly device: EthernetDevice;
  close(): void;
}

export function ipv4_number(address: string) {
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

export function ipv4_string(address: number) {
  return [address >>> 24, (address >>> 16) & 255, (address >>> 8) & 255, address & 255].join(".");
}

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

export function valid_port(port: number) {
  return Number.isInteger(port) && port > 0 && port <= 65535;
}

export interface ParsedIpPacket {
  source: number;
  destination: number;
  protocol: number;
  payload: Uint8Array;
}
