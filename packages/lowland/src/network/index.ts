// SPDX-License-Identifier: MIT

/** In-memory Ethernet and IPv4 networking, usable with or without a VM. */
export { ethernetNetwork } from "./ethernet.ts";
export type { EthernetNetwork, EthernetPort, MacAddress } from "../internal/ethernet.ts";
export { ipv4Host, type IPv4HostOptions } from "./ipv4.ts";
export type {
  Binding,
  IPv4Host,
  NetworkAddress,
  TcpConnection,
  TcpConnectOptions,
  TcpHandler,
  TcpSession,
  UdpConnection,
  UdpConnectOptions,
  UdpDatagram,
  UdpHandler,
  UdpSession,
} from "./types.ts";
